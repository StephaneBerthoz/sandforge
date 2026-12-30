/**
 * An org of one object, in memory, that takes the updates and the upserts of a
 * real client through its REST API and through its SOAP API alike, and saves
 * both the same way: what two runs leave there tells whether the two paths
 * come to the same end.
 *
 * Each path reads a value as Salesforce does there. REST reads JSON: a null or
 * an empty text empties a field, the offset of a date and time needs no colon,
 * a value that is not of the type of its field refuses its record alone, and a
 * relation names its record by a key. The SOAP API reads the text of a tag as
 * XML writes the type of the field: one it cannot read refuses the whole call,
 * as one past its size does; an empty tag leaves the field as it was, and
 * `fieldsToNull` empties it, unless the record is to be created and the field
 * is one the org does not take empty there (`REQUIRED_FIELD_MISSING`), as an
 * org answered of `Opportunity.ContactId`, set at a creation alone.
 *
 * A record created is given the default of each field its row does not say;
 * a field named empty keeps none. An update of a followed object makes a post
 * unless the call asks for none.
 *
 * The statements and the rows it takes it asks of the real org's describes
 * (`realDescribes.ts`), as the other fake orgs do.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import { PassThrough } from 'node:stream';
import type { Connection } from 'jsforce';

import { proxiedConnection } from '../core/connection/proxiedConnection.js';
import { writeAsTheOrg, type RealDescribesOptions } from './realDescribes.js';
import { readAsTheOrg } from './realReads.js';

/** Who asks the real describes, as their survey names it. */
const ASKED_BY = { fake: 'restAndSoap' };

type Row = Record<string, unknown>;

/** Why a row is refused, as REST words it. */
export interface OrgError {
  statusCode: string;
  message: string;
  fields: string[];
}

/** A field of the object: a text a user may write and leave empty, unless told. */
export interface OrgField {
  name: string;
  type?: string;
  /** Set as a record is created, never after. */
  updateable?: false;
  nillable?: false;
  caseSensitive?: true;
  /** What a record created without it is given. */
  default?: unknown;
}

export interface RestAndSoapOptions {
  objectApiName: string;
  fields: readonly OrgField[];
  /** The records it holds, each with its Id. */
  records?: readonly Row[];
  /** Per relation, the lookup it is of and the Ids of its records by the key named. */
  relations?: Readonly<Record<string, { lookup: string; ids: Readonly<Record<string, string>> }>>;
  /** The Id of the record a blocking duplicate rule matches a row with. */
  duplicateOf?: (row: Row) => string | undefined;
  /** What a validation rule says of a row, or another refusal of it. */
  invalid?: (row: Row) => string | OrgError | undefined;
  /** The owner its active assignment rules give a record, where a call has them apply. */
  assignsTo?: string;
  /** Whether it refuses every query. */
  queriesRefused?: boolean;
  /** The most characters of a SOAP call it takes. */
  soapMax?: number;
  /** The code it refuses whole every SOAP call past the first with. */
  refusesAfterOne?: string;
  /** What it does with a field the real org would refuse: refuses it when absent. */
  describes?: RealDescribesOptions;
}

/** The org, and what it was asked. */
export interface RestAndSoapOrg {
  conn: Connection;
  /** The records, by Id. */
  held: Map<string, Row>;
  describe: (objectApiName: string) => Promise<Row>;
  /** The calls it had, in order: `soap upsert 2`, `rest update 1`, `query`. */
  calls: string[];
  /** The bodies of the SOAP calls. */
  envelopes: string[];
  /** The Ids of the records whose update made a post. */
  posts: string[];
}

/** A value read of a call: what the field is to hold, or why it cannot be read. */
type Read = { value: unknown } | { error: string };

const GIVEN = new Set(['OwnerId', 'RecordTypeId', 'CurrencyIsoCode']);
const NUMBERS = new Set(['int', 'double', 'currency', 'percent']);

/** A value as the org holds it: a text with no space around it, a moment in universal time. */
function heldAs(type: string, text: string): Read {
  if (NUMBERS.has(type)) {
    return Number.isNaN(Number(text)) ? { error: text } : { value: Number(text) };
  }
  if (type === 'boolean') {
    return ['true', 'false'].includes(text) ? { value: text === 'true' } : { error: text };
  }
  if (type === 'date') {
    return /^\d{4}-\d\d-\d\d$/.test(text) ? { value: text } : { error: text };
  }
  if (type === 'time') {
    return /^\d\d:\d\d:\d\d(\.\d+)?Z?$/.test(text) ? { value: text } : { error: text };
  }
  if (type === 'datetime') {
    const at = Date.parse(text.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
    return Number.isNaN(at) || !text.includes('T')
      ? { error: text }
      : { value: new Date(at).toISOString() };
  }
  return { value: text.trim() === '' ? null : text.trim() };
}

const unescaped = (text: string): string =>
  text
    // A reader of XML hands over a line ending as a line feed.
    .replace(/\r\n?/g, '\n')
    .replaceAll('&#13;', '\r')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');

const escaped = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const envelope = (statusCode: number, inside: string): Row => ({
  statusCode,
  headers: { 'content-type': 'text/xml;charset=UTF-8' },
  body:
    '<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope ' +
    'xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" ' +
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><soapenv:Body>' +
    `${inside}</soapenv:Body></soapenv:Envelope>`,
});

const fault = (code: string, words: string): Row =>
  envelope(
    500,
    `<soapenv:Fault><faultcode>${code}</faultcode><faultstring>${escaped(words)}</faultstring>` +
      '</soapenv:Fault>',
  );

const json = (statusCode: number, body: unknown): Row => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/** See the module's comment. */
export async function restAndSoapOrg(options: RestAndSoapOptions): Promise<RestAndSoapOrg> {
  const { objectApiName, describes = {} } = options;
  const fieldOf = (name: string): Required<Pick<OrgField, 'name' | 'type'>> & OrgField => {
    const field = options.fields.find((f) => f.name.toLowerCase() === name.toLowerCase());
    return { type: 'string', ...(field ?? { name }) };
  };
  const held = new Map((options.records ?? []).map((row) => [String(row.Id), { ...row }]));
  const org: Omit<RestAndSoapOrg, 'conn' | 'describe'> = {
    held,
    calls: [],
    envelopes: [],
    posts: [],
  };
  let created = 0;

  const refusal = (statusCode: string, message: string, fields: string[] = []): OrgError => ({
    ...{ statusCode, message, fields },
  });

  /** Save a row read of either path; `emptied`, the fields the SOAP API named empty. */
  const save = (
    row: Row,
    key: string | undefined,
    call: { emptied?: readonly string[]; assigns: boolean; posts: boolean },
  ): { id: string | null; success: boolean; created?: boolean; errors: OrgError[] } => {
    const refused = (error: OrgError) => ({ id: null, success: false, errors: [error] });
    const compared = (value: unknown): string =>
      key !== undefined && fieldOf(key).caseSensitive === true
        ? String(value)
        : String(value).toLowerCase();
    const found =
      key === undefined || key === 'Id'
        ? held.get(String(row.Id))
        : [...held.values()].find((record) => compared(record[key]) === compared(row[key]));
    const names = Object.keys(row).filter((name) => name !== 'Id');
    if (found === undefined) {
      const vain = (call.emptied ?? []).filter((name) => {
        const field = fieldOf(name);
        return (
          GIVEN.has(field.name) ||
          field.updateable === false ||
          field.nillable === false ||
          field.type === 'boolean'
        );
      });
      if (vain.length > 0) {
        const words = `Required fields are missing: [${vain.join(', ')}]`;
        return refused(refusal('REQUIRED_FIELD_MISSING', words, vain));
      }
    } else {
      const fixed = names.filter((n) => fieldOf(n).updateable === false && row[n] !== null);
      if (fixed.length > 0) {
        const words = `Unable to create/update fields: ${fixed.join(', ')}.`;
        return refused(refusal('INVALID_FIELD_FOR_INSERT_UPDATE', words, fixed));
      }
    }
    // A field set at a creation alone, named empty in a record held, is taken as an org took it.
    const written = Object.fromEntries(
      Object.entries(row).filter(
        ([name, value]) =>
          found === undefined || value !== null || fieldOf(name).updateable !== false,
      ),
    );
    const kind = found === undefined ? 'create' : 'update';
    const nobodyMay = writeAsTheOrg(objectApiName, kind, written, describes, ASKED_BY);
    if (nobodyMay !== undefined) return refused(nobodyMay);
    const ruled = options.invalid?.(row);
    if (typeof ruled === 'string') {
      return refused(refusal('FIELD_CUSTOM_VALIDATION_EXCEPTION', ruled));
    }
    if (ruled !== undefined) return refused(ruled);
    const matched = options.duplicateOf?.(row);
    if (matched !== undefined) {
      const words = 'Use one of these records?';
      const error = refusal('DUPLICATES_DETECTED', words);
      // REST alone names the record the rule matched.
      return refused(call.emptied ? error : Object.assign(error, { duplicateResult: { matched } }));
    }
    const Id = found ? String(found.Id) : `006${String(++created).padStart(12, '0')}AAA`;
    const defaults = found
      ? {}
      : Object.fromEntries(
          options.fields.flatMap((field) => {
            const { name } = field;
            const unsaid = row[name] === undefined || (row[name] === null && GIVEN.has(name));
            return unsaid && 'default' in field ? [[name, field.default]] : [];
          }),
        );
    const owner = call.assigns && options.assignsTo ? { OwnerId: options.assignsTo } : {};
    if (found && call.posts) org.posts.push(Id);
    held.set(Id, { ...found, ...row, ...defaults, ...owner, Id });
    return { id: Id, success: true, errors: [], ...(key ? { created: !found } : {}) };
  };

  /** A row of JSON as the org reads it, or why it does not take it. */
  const fromJson = (sent: Row): Row | OrgError => {
    const row: Row = {};
    for (const [name, value] of Object.entries(sent)) {
      if (name === 'attributes') continue;
      if (name === 'id' || name === 'Id') row.Id = value;
      else if (typeof value === 'object' && value !== null) {
        const relation = options.relations?.[name];
        const id = relation?.ids[String(Object.values(value)[0])];
        if (relation === undefined || id === undefined) {
          return refusal('INVALID_FIELD', `Foreign key external ID not found for ${name}`);
        }
        row[relation.lookup] = id;
      } else if (options.relations?.[name] === undefined) {
        const field = fieldOf(name);
        const read: Read =
          value === null || value === '' ? { value: null } : heldAs(field.type, String(value));
        if ('error' in read) {
          const words = `${field.name}: value not of required type: ${read.error}`;
          return refusal('INVALID_TYPE_ON_FIELD_IN_RECORD', words, [field.name]);
        }
        row[field.name] = read.value;
      }
    }
    return row;
  };

  const bySoap = (body: string): Row => {
    org.envelopes.push(body);
    const key = /<m:externalIDFieldName>(\w+)</.exec(body)?.[1];
    const records = [...body.matchAll(/<m:sObjects>(.*?)<\/m:sObjects>/gs)].map(([, one]) => one);
    const call = key === undefined ? 'update' : 'upsert';
    org.calls.push(`soap ${call} ${records.length}`);
    if (body.length > (options.soapMax ?? Infinity)) {
      return fault('sf:EXCEEDED_MAX_SIZE_REQUEST', 'the request is too large');
    }
    if (options.refusesAfterOne !== undefined && org.envelopes.length > 1) {
      return fault(`sf:${options.refusesAfterOne}`, 'refused whole');
    }
    const rows: Array<{ row: Row; emptied: string[] }> = [];
    for (const inside of records) {
      const row: Row = {};
      const emptied: string[] = [];
      for (const [, name, text] of inside.matchAll(/<s:(\w+)>(.*?)<\/s:\1>/gs)) {
        if (name === 'type') continue;
        const field = fieldOf(name === 'fieldsToNull' ? text : name);
        if (name === 'fieldsToNull') {
          if (options.relations?.[text] !== undefined) {
            return fault('sf:INVALID_FIELD', `No such column '${text}' on entity`);
          }
          emptied.push(field.name);
          row[field.name] = null;
        } else if (name === 'Id') row.Id = text;
        else if (text.trim() !== '') {
          const read = heldAs(field.type, unescaped(text));
          const colon = field.type !== 'datetime' || !/[+-]\d{4}$/.test(text);
          if ('error' in read || !colon) {
            const type = field.type === 'datetime' ? 'dateTime' : field.type;
            return fault(
              'soapenv:Client',
              `'${text}' is not a valid value for the type xsd:${type}`,
            );
          }
          row[field.name] = read.value;
        }
      }
      rows.push({ row, emptied });
    }
    const assigns = body.includes('<m:useDefaultRule>true<');
    const posts = !body.includes('<m:disableFeedTracking>true<');
    const results = rows.map(({ row, emptied }) => {
      const answer = save(row, key, { emptied, assigns, posts });
      const errors = answer.errors.map(
        ({ statusCode, message, fields }) =>
          `<errors>${fields.map((f) => `<fields>${f}</fields>`).join('')}` +
          `<message>${escaped(message)}</message><statusCode>${statusCode}</statusCode></errors>`,
      );
      const made = answer.created === undefined ? '' : `<created>${answer.created}</created>`;
      const id = answer.id === null ? '<id xsi:nil="true"/>' : `<id>${answer.id}</id>`;
      return `<result>${made}${errors.join('')}${id}<success>${answer.success}</success></result>`;
    });
    return envelope(200, `<${call}Response>${results.join('')}</${call}Response>`);
  };

  const answer = (request: { url: string; body?: string; headers: Record<string, string> }) => {
    const { url, body = '' } = request;
    if (url.includes('/services/Soap/')) return bySoap(body);
    if (url.includes('/query?q=')) {
      org.calls.push('query');
      if (options.queriesRefused) {
        return json(400, [{ errorCode: 'INVALID_FIELD', message: 'can not be filtered' }]);
      }
      const soql = decodeURIComponent(url.split('?q=')[1].replaceAll('+', ' '));
      const noColumn = readAsTheOrg(soql, describes, ASKED_BY);
      if (noColumn) return json(400, [{ errorCode: noColumn.name, message: noColumn.message }]);
      const [, key = 'Id', list] = /WHERE (\w+) IN \((.*)\)$/s.exec(soql) ?? [];
      if (list === undefined) {
        return json(200, { totalSize: held.size, done: true, records: [...held.values()] });
      }
      const asked = [...list.matchAll(/'((?:[^'\\]|\\.)*)'|([\d.-]+)/g)].map(([, text, number]) =>
        text === undefined ? Number(number) : text.replace(/\\(.)/g, '$1').toLowerCase(),
      );
      const records = [...held.values()].filter((record) => {
        const value = record[key];
        return asked.includes(typeof value === 'number' ? value : String(value).toLowerCase());
      });
      return json(200, {
        ...{ totalSize: records.length, done: true },
        records: records.map((record) => ({ attributes: {}, [key]: record[key] })),
      });
    }
    const { records } = JSON.parse(body) as { records: Row[] };
    const key = /\/composite\/sobjects\/\w+\/(\w+)$/.exec(url)?.[1];
    org.calls.push(`rest ${key === undefined ? 'update' : 'upsert'} ${records.length}`);
    const assigns = request.headers['Sforce-Auto-Assign'] !== 'FALSE';
    return json(
      200,
      records.map((sent) => {
        const row = fromJson(sent);
        return 'statusCode' in row
          ? { id: null, success: false, errors: [row] }
          : save(row as Row, key, { assigns, posts: true });
      }),
    );
  };

  const conn = await proxiedConnection(
    { instanceUrl: 'https://example.my.salesforce.com', accessToken: '00D!a', version: '66.0' },
    {},
  );
  conn._transport = {
    httpRequest: (request: Parameters<typeof answer>[0]) =>
      Object.assign(
        Promise.resolve().then(() => answer(request)),
        { stream: () => new PassThrough() },
      ),
  } as never;
  const describe = async (name: string): Promise<Row> => ({
    name,
    feedEnabled: name === objectApiName,
    childRelationships: [
      { childSObject: `${name}Feed`, field: 'ParentId', relationshipName: 'Feeds' },
    ],
    fields: options.fields.map((field) => ({
      ...{ name: field.name, type: field.type ?? 'string', createable: true },
      ...{ updateable: field.updateable !== false, nillable: field.nillable !== false },
      caseSensitive: field.caseSensitive === true,
      defaultedOnCreate: 'default' in field,
    })),
  });
  return { ...org, conn, describe };
}
