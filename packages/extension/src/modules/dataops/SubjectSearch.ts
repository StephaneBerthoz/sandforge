import type {
  SubjectIdentifierKind,
  SubjectIdentifiers,
  SubjectRecord,
  SubjectSearchObject,
  SubjectSearchedField,
} from '@sandforge/shared';
import { phoneDigits, SUBJECT_PHONE_MATCH_DIGITS } from '@sandforge/shared';

import { articleReads } from '../../core/common/articleReads.js';
import { assertSoqlIdentifier, sanitizeSoqlValue } from '../../core/common/soqlValidator.js';
import { extractErrorMessage } from '../../core/common/extractErrorMessage.js';
import { MAX_STATEMENT_URI_CHARS, uriLength } from '../../core/common/wideRead.js';
import { askedWithArchived } from './archivedActivities.js';
import { describedObjectSchema } from './DataQualityScanner.js';
import type { DescribedField } from './DataQualityScanner.js';
import type { OrgSession } from './RecordRemoval.js';
import { isRecordId } from './RecordRemoval.js';
import { subjectSearchFields } from './personalDataFields.js';

/** What a subject search is asked. */
export interface SubjectSearchRequest {
  objects: string[];
  identifiers: SubjectIdentifiers;
  /** Records listed per object, at most. */
  limit: number;
}

/**
 * The digits a phone search compares: the last ones typed. A number is stored
 * as it was typed, with or without its country code, so two spellings of one
 * line share their last digits and little else.
 */
export function phoneTail(phone: string): string {
  return phoneDigits(phone).slice(-SUBJECT_PHONE_MATCH_DIGITS);
}

/**
 * A `LIKE` pattern that matches the tail however the number is punctuated:
 * each digit, in order, with anything between. The org cannot strip spaces
 * and dots from a phone field, so it is asked for a superset, and each record
 * it returns is compared digit by digit before it is listed.
 */
export function phoneLikePattern(tail: string): string {
  return `%${[...tail].join('%')}%`;
}

/**
 * The zeros of the other digits a number is typed in: Arabic, Persian,
 * Devanagari and full-width. A text compares by its characters, so `LIKE '%5%'`
 * finds no `٥`.
 */
const OTHER_ZEROS = [0x0660, 0x06f0, 0x0966, 0xff10];

/** The condition that finds a tail in a phone field, whichever digits the number was typed in. */
export function phoneCondition(name: string, tail: string): string {
  const typed = [0x30, ...OTHER_ZEROS].map((zero) =>
    tail.replace(/\d/g, (digit) => String.fromCodePoint(zero + Number(digit))),
  );
  return typed.map((digits) => `${name} LIKE '${phoneLikePattern(digits)}'`).join(' OR ');
}

/** A field searched, and the condition that finds the identifier in it. */
interface Condition {
  field: DescribedField;
  kind: SubjectIdentifierKind;
  soql: string;
  matches: (value: unknown) => boolean;
}

/** Text compared the way the org compares it with `=`: whatever the case. */
export function sameText(value: unknown, expected: string): boolean {
  return typeof value === 'string' && value.trim().toLowerCase() === expected.trim().toLowerCase();
}

/** The condition that finds `identifiers` in one field, when the field is searched for them. */
function conditionFor(
  field: DescribedField,
  kind: SubjectIdentifierKind,
  identifiers: SubjectIdentifiers,
): Condition | undefined {
  const name = assertSoqlIdentifier(field.name);
  if (kind === 'email' && identifiers.email) {
    const email = identifiers.email.trim();
    return {
      field,
      kind,
      soql: `${name} = '${sanitizeSoqlValue(email)}'`,
      matches: (value) => sameText(value, email),
    };
  }
  if (kind === 'phone' && identifiers.phone) {
    const tail = phoneTail(identifiers.phone);
    return {
      field,
      kind,
      soql: phoneCondition(name, tail),
      matches: (value) => typeof value === 'string' && phoneDigits(value).includes(tail),
    };
  }
  if (kind === 'name' && identifiers.name) {
    const person = identifiers.name.trim();
    return {
      field,
      kind,
      soql: `${name} = '${sanitizeSoqlValue(person)}'`,
      matches: (value) => sameText(value, person),
    };
  }
  return undefined;
}

/**
 * Room kept in a statement for what its read may add to it: one status of the
 * article versions, the live rows of the tasks, the id a count goes on from.
 */
const ROOM_OF_A_READ = 200;

/** Ids one page of a count takes. */
const IDS_PER_PAGE = 2_000;

/** One statement of a search: the condition it finds records by, and the read that lists them. */
interface SearchStatement {
  where: string;
  soql: string;
}

/**
 * The statements a search of one object is asked in: one, unless it names more
 * fields than the org takes in a statement. A number is looked for in the
 * digits of five scripts, some six hundred characters a phone field once
 * encoded, and an object of some twenty-five of them was refused whole. Each
 * statement reads the fields it searches, and no other.
 */
function statementsOf(
  objectApiName: string,
  conditions: readonly Condition[],
  nameField: string | undefined,
  limit: number,
): SearchStatement[] {
  const statementOf = (group: readonly Condition[]): SearchStatement => {
    const where = group.map((c) => c.soql).join(' OR ');
    const columns = [
      ...new Set(['Id', ...(nameField ? [nameField] : []), ...group.map((c) => c.field.name)]),
    ].map(assertSoqlIdentifier);
    return {
      where,
      soql:
        `SELECT ${columns.join(', ')} FROM ${objectApiName} WHERE ${where} ` +
        `ORDER BY Id LIMIT ${limit}`,
    };
  };
  const groups: Condition[][] = [[]];
  for (const condition of conditions) {
    const group = groups[groups.length - 1];
    const length = uriLength(statementOf([...group, condition]).soql) + ROOM_OF_A_READ;
    if (group.length > 0 && length > MAX_STATEMENT_URI_CHARS) groups.push([condition]);
    else group.push(condition);
  }
  return groups.map(statementOf);
}

/**
 * How many records a search found, each counted once: a person whose number
 * two statements found is one record. The counts of the statements say it when
 * one alone found something, the rows they listed when none was cut; past
 * that, their ids are read, a page at a time.
 */
async function countedOnce(
  ask: (soql: string) => Promise<{ records: unknown[] }>,
  objectApiName: string,
  holding: ReadonlyArray<{ list: SearchStatement; counted: number }>,
  listed: number,
  limit: number,
): Promise<number> {
  if (holding.length < 2) return holding[0]?.counted ?? 0;
  if (holding.every(({ counted }) => counted <= limit)) return listed;
  const ids = new Set<string>();
  for (const { list } of holding) {
    let after: string | undefined;
    do {
      const where = after === undefined ? list.where : `(${list.where}) AND Id > '${after}'`;
      const { records } = await ask(
        `SELECT Id FROM ${objectApiName} WHERE ${where} ORDER BY Id LIMIT ${IDS_PER_PAGE}`,
      );
      const page = records.flatMap((row) => {
        const id = (row as { Id?: unknown } | null)?.Id;
        return isRecordId(id) ? [id] : [];
      });
      for (const id of page) ids.add(id);
      after = page.length < IDS_PER_PAGE ? undefined : page[page.length - 1];
    } while (after !== undefined);
  }
  return ids.size;
}

/** Search one object. A describe or a query the org refuses fails the object, not the search. */
async function searchObject(
  conn: Pick<OrgSession, 'describe' | 'query'>,
  requested: string,
  request: SubjectSearchRequest,
): Promise<SubjectSearchObject> {
  try {
    const described = describedObjectSchema.parse(
      await conn.describe(assertSoqlIdentifier(requested)),
    );
    const objectApiName = assertSoqlIdentifier(described.name);
    if (described.queryable === false) throw new Error(`${objectApiName} cannot be queried.`);

    const conditions = subjectSearchFields(described).flatMap(({ field, kind }) => {
      const condition = conditionFor(field, kind, request.identifiers);
      return condition ? [condition] : [];
    });
    if (conditions.length === 0) {
      return { status: 'skipped', objectApiName: requested, label: described.label };
    }
    const searched: SubjectSearchedField[] = conditions.map((c) => ({
      fieldApiName: c.field.name,
      label: c.field.label,
      kind: c.kind,
    }));

    // Counted first: an object that holds none of it costs one query that
    // returns no record, or one a group of its fields where a single statement
    // cannot name them all. Among tasks and events, those the org archived are
    // the person's too, which a plain query leaves out.
    const reads = articleReads(conn);
    const ask = askedWithArchived((soql, options) => reads.query(soql, options));
    const nameField = described.fields.find((f) => f.nameField === true);
    const lists = statementsOf(objectApiName, conditions, nameField?.name, request.limit);
    const holding: Array<{ list: SearchStatement; counted: number }> = [];
    for (const list of lists) {
      const { totalSize } = await ask(`SELECT COUNT() FROM ${objectApiName} WHERE ${list.where}`);
      if (totalSize > 0) holding.push({ list, counted: totalSize });
    }

    // One row a record, with what each statement that found it reads of it.
    const rows = new Map<string, Record<string, unknown>>();
    for (const { list } of holding) {
      for (const raw of (await ask(list.soql)).records) {
        if (typeof raw !== 'object' || raw === null) continue;
        const record = raw as Record<string, unknown>;
        if (isRecordId(record.Id)) rows.set(record.Id, { ...rows.get(record.Id), ...record });
      }
    }
    const counted = await countedOnce(ask, objectApiName, holding, rows.size, request.limit);
    const records: SubjectRecord[] = [];
    const first = [...rows].sort(([a], [b]) => (a < b ? -1 : 1)).slice(0, request.limit);
    for (const [id, record] of first) {
      const matchedBy = [
        ...new Set(
          conditions.filter((c) => c.matches(record[c.field.name])).map((c) => c.field.name),
        ),
      ];
      // A phone pattern lets through numbers that hold the digits apart; the
      // digit comparison leaves them out.
      if (matchedBy.length === 0) continue;
      const name = nameField ? record[nameField.name] : null;
      records.push({
        id,
        name: typeof name === 'string' ? name : null,
        matchedBy,
      });
    }
    return {
      status: 'searched',
      objectApiName: requested,
      label: described.label,
      counted,
      records,
      truncated: counted > request.limit,
      searched,
    };
  } catch (err: unknown) {
    return {
      status: 'failed',
      objectApiName: requested,
      message: withoutIdentifiers(extractErrorMessage(err), request.identifiers),
    };
  }
}

/**
 * An error message with the identifiers searched for taken out. The org
 * quotes the query it refuses, and the query holds them; the message goes on
 * to the page and to whatever the page does with it.
 */
export function withoutIdentifiers(message: string, identifiers: SubjectIdentifiers): string {
  let cleaned = message;
  for (const value of [identifiers.email, identifiers.name, identifiers.phone]) {
    const needle = value?.trim();
    if (!needle) continue;
    cleaned = cleaned.replace(new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '…');
  }
  return cleaned;
}

/**
 * Find the records of `request.objects` that hold one person's email address,
 * name or phone number.
 *
 * An address is looked for in the object's email fields and a number in its
 * phone fields, by the type the org gives them; a name in the record's name
 * field. Each object is counted first (`SELECT COUNT()`), and only an object
 * that holds something is read, up to `request.limit` records by Id. One with
 * more phone fields than a statement takes is asked in several, and a record
 * two of them find is counted and listed once. A search that matched more says
 * so: only the records listed can be exported or erased.
 *
 * @param conn - The org.
 * @param request - The objects, the identifiers, and the bound.
 */
export async function searchSubject(
  conn: Pick<OrgSession, 'describe' | 'query'>,
  request: SubjectSearchRequest,
): Promise<SubjectSearchObject[]> {
  const objects: SubjectSearchObject[] = [];
  for (const objectApiName of request.objects) {
    objects.push(await searchObject(conn, objectApiName, request));
  }
  return objects;
}
