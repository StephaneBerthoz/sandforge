/**
 * An org that follows some fields of an object in the feed of its records,
 * put over the fake connection a test has: an update of one of them makes a
 * post of type `TrackedChange` with the value before and the one after, as an
 * org delivered by Salesforce does for the name of a contact, unless it comes
 * through the SOAP API and asks for none (`DisableFeedTrackingHeader`).
 *
 * The posts answer the two statements a run reads them by, of `FeedItem` and
 * of the feed of the object (`ContactFeed`), their changes under each, held to
 * the type, the records and the Ids the statement names; and are deleted one
 * by one, those of `refuses` refused as the org refuses a post of someone
 * else.
 *
 * An upsert through the SOAP API is refused a record to be created that names
 * empty a field the org gives every record, or one set as it is created and
 * never after, as an org answered of `Opportunity.ContactId`; through REST the
 * same record is taken (`restAndSoapOrg.ts` holds both to every type).
 *
 * What it lets through it asks of the real org's describes
 * (`realDescribes.ts`), and refuses as the org does unless told to survey: a
 * column a post does not have, a field no user may write.
 *
 * Lives under `src/test/`: a helper, not a suite.
 */

import { PassThrough } from 'node:stream';

import { realFieldTakes, writeAsTheOrg, type RealDescribesOptions } from './realDescribes.js';
import { readAsTheOrg } from './realReads.js';

/** Who asks the real describes, as their survey names it. */
const ASKED_BY = { fake: 'followed' };

type Row = Record<string, unknown>;
// The fake connections of the tests are plain objects of functions, each typed its own way.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Faked = Record<string, any>;

/** A post in the feed of a record. */
export interface FollowedPost {
  Id: string;
  ParentId: string;
  Type: string;
  CommentCount: number;
  /** The changes it says: the field with its object, the value before and the one after. */
  changes: Array<{ FieldName: string; OldValue: unknown; NewValue: unknown }>;
}

export interface FollowedOptions {
  objectApiName: string;
  /** The fields it follows. */
  fields: readonly string[];
  /** A record as it stands, by its Id: what an update changes. */
  recordOf: (id: string) => Row | undefined;
  /** The Id of the record an upsert finds by its key; absent, an upsert makes no post. */
  idByKey?: (row: Row) => string | undefined;
  /** Whether the SOAP API takes the calls; refused whole otherwise. */
  soap?: boolean;
  /** A SOAP call it answers another way: a code it refuses it whole with, or `unread`, taken with an answer cut short. */
  soapSays?: (call: number) => string | undefined;
  /** What it refuses of a row it is sent, a validation rule's message for one. */
  invalid?: (row: Row) => string | undefined;
  /** Whether its describe of posts says the user may delete them; false for one with no access to Chatter. */
  deletable?: boolean;
  /** What it refuses a read of posts with, the first being 1. */
  readRefused?: (read: number) => string | undefined;
  /** The posts it refuses to delete. */
  refuses?: (post: FollowedPost) => boolean;
  /** What it does with a field the real org would refuse: refuses it when absent. */
  describes?: RealDescribesOptions;
}

/** What an org followed through {@link followInFeed} holds, and what it was asked. */
export interface Followed {
  posts: FollowedPost[];
  /** The statements that read posts. */
  statements: string[];
  /** The bodies of the SOAP calls it received. */
  soapCalls: string[];
  /** Put a post in the feed of a record: a tracked one, or what a person wrote. */
  post(of: Partial<FollowedPost> & { ParentId: string }): FollowedPost;
}

const listIn = (soql: string, field: string): string[] | undefined =>
  new RegExp(`${field} IN \\(([^)]*)\\)`)
    .exec(soql)?.[1]
    ?.split(',')
    .map((id) => id.trim().replaceAll("'", ''));

const unescaped = (text: string): string =>
  text
    .replaceAll('&#13;', '\r')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');

const envelope = (statusCode: number, inside: string): Row => ({
  statusCode,
  headers: { 'content-type': 'text/xml;charset=UTF-8' },
  body:
    '<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope ' +
    'xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body>' +
    `${inside}</soapenv:Body></soapenv:Envelope>`,
});

/** The rows of an `update` or an `upsert` call of the SOAP API: the emptied fields null, the others their text. */
export function rowsOfCall(body: string): { type: string; rows: Row[] } {
  let type = '';
  const rows = [...body.matchAll(/<m:sObjects>(.*?)<\/m:sObjects>/gs)].map(([, inside]) => {
    const row: Row = {};
    for (const [, name, text] of inside.matchAll(/<s:(\w+)>(.*?)<\/s:\1>/gs)) {
      if (name === 'type') type = text;
      else if (name === 'fieldsToNull') row[text] = null;
      else row[name] = unescaped(text);
    }
    return row;
  });
  return { type, rows };
}

/** Have the org behind `conn` follow the fields of an object: see the module's comment. */
export function followInFeed(conn: Faked, options: FollowedOptions): Followed {
  const { objectApiName, recordOf } = options;
  const feed = objectApiName.endsWith('__c')
    ? objectApiName.replace(/__c$/, '__Feed')
    : `${objectApiName}Feed`;
  let next = 0;
  const held: Followed = {
    posts: [],
    statements: [],
    soapCalls: [],
    post: (of) => {
      const Id = `0D5${String(++next).padStart(15, '0')}`;
      const post = { Id, Type: 'TrackedChange', CommentCount: 0, changes: [], ...of };
      held.posts.push(post);
      return post;
    },
  };
  /** The posts an update of `rows` makes, looked at before it: said once the row is saved. */
  const idIn = (row: Row): string =>
    typeof row.Id === 'string' ? row.Id : (options.idByKey?.(row) ?? '');
  const changesOf = (rows: readonly Row[]): FollowedPost['changes'][] =>
    rows.map((row) => {
      const before = recordOf(idIn(row));
      if (before === undefined) return [];
      return Object.keys(row)
        .filter((field) => options.fields.includes(field) && before[field] !== row[field])
        .map((field) => ({
          FieldName: `${objectApiName}.${field}`,
          OldValue: before[field] ?? null,
          NewValue: row[field] ?? null,
        }));
    });
  const sobject = conn.sobject;
  const describes = options.describes ?? {};
  const listOf = (rows: Row | Row[]): Row[] => (Array.isArray(rows) ? rows : [rows]);
  /** What a rule of the test's refuses of a row, said before what the real org would. */
  const ruleOn = (row: Row): ReturnType<typeof writeAsTheOrg> => {
    const message = options.invalid?.(row);
    if (message === undefined) return undefined;
    return { statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION', message, fields: [] };
  };
  /** What an upsert does with the record of `row`: creates it where none is held under its key. */
  const kindOf = (row: Row): 'create' | 'update' =>
    options.idByKey !== undefined && recordOf(idIn(row)) === undefined ? 'create' : 'update';
  /** What the SOAP API refuses of the fields an upsert names empty in a record it is to create. */
  const namedEmpty = (row: Row): ReturnType<typeof writeAsTheOrg> => {
    const fields = Object.keys(row).filter(
      (field) =>
        row[field] === null &&
        (['OwnerId', 'RecordTypeId', 'CurrencyIsoCode'].includes(field) ||
          realFieldTakes(objectApiName, field, 'update', describes.functions) === false),
    );
    if (fields.length === 0) return undefined;
    const message = `Required fields are missing: [${fields.join(', ')}]`;
    return { statusCode: 'REQUIRED_FIELD_MISSING', message, fields };
  };
  /** Write the rows the org takes, `refused` what it says of the others, each in its place. */
  const write = async (
    call: 'update' | 'upsert',
    rows: Row[],
    refused: Array<ReturnType<typeof writeAsTheOrg>>,
    posts: boolean,
    more: unknown[],
  ): Promise<Row[]> => {
    const changes = changesOf(rows);
    const parents = rows.map(idIn);
    const taken = rows.filter((_, i) => refused[i] === undefined);
    const saved: Row[] = taken.length > 0 ? await sobject(objectApiName)[call](taken, ...more) : [];
    const answers = saved.values();
    const answer = refused.map((error): Row =>
      error ? { id: null, success: false, errors: [error] } : (answers.next().value ?? {}),
    );
    parents.forEach((ParentId, i) => {
      if (posts && answer[i].success === true && changes[i].length > 0) {
        held.post({ ParentId, changes: changes[i] });
      }
    });
    return answer;
  };
  const { describe, query, destroy } = conn;
  Object.assign(conn, {
    instanceUrl: conn.instanceUrl ?? 'https://example.my.salesforce.com',
    accessToken: conn.accessToken ?? 'token',
    version: conn.version ?? '66.0',
    describe: async (name: string) => {
      if (name === 'FeedItem') {
        return { name, deletable: options.deletable !== false, fields: [] };
      }
      const described = await describe(name);
      if (name !== objectApiName) return described;
      const children = described.childRelationships ?? [];
      const feeds = { childSObject: feed, field: 'ParentId', relationshipName: 'Feeds' };
      return { ...described, feedEnabled: true, childRelationships: [...children, feeds] };
    },
    query: async (soql: string, ...more: unknown[]) => {
      if (!new RegExp(`\\) FROM (?:FeedItem|${feed}) `).test(soql)) return query(soql, ...more);
      const refused = readAsTheOrg(soql, describes, ASKED_BY);
      if (refused) throw refused;
      held.statements.push(soql);
      const gaveUp = options.readRefused?.(held.statements.length);
      if (gaveUp !== undefined) throw new Error(gaveUp);
      const parents = listIn(soql, 'ParentId');
      const after = /\bId > '(\w+)'/.exec(soql)?.[1] ?? '';
      const type = /\bType = '(\w+)'/.exec(soql)?.[1];
      const records = held.posts
        .filter((post) => type === undefined || post.Type === type)
        .filter((post) => parents === undefined || parents.includes(post.ParentId))
        .filter((post) => post.Id > after)
        .slice(0, Number(/LIMIT (\d+)/.exec(soql)?.[1] ?? '2000'))
        .map(({ Id, ParentId, CommentCount, changes }) => ({
          ...{ Id, ParentId, CommentCount },
          FeedTrackedChanges:
            changes.length > 0 ? { totalSize: changes.length, done: true, records: changes } : null,
        }));
      return { totalSize: records.length, done: true, records };
    },
    destroy: async (name: string, ids: string[], ...more: unknown[]) => {
      if (name !== 'FeedItem') return destroy(name, ids, ...more);
      return ids.map((id) => {
        const at = held.posts.findIndex((post) => post.Id === id);
        if (at < 0 || options.refuses?.(held.posts[at])) {
          const message = 'insufficient access rights on object id';
          return {
            ...{ id, success: false },
            errors: [{ statusCode: 'INSUFFICIENT_ACCESS_OR_READONLY', message, fields: [] }],
          };
        }
        held.posts.splice(at, 1);
        return { id, success: true, errors: [] };
      });
    },
    sobject: (name: string) =>
      name === objectApiName
        ? {
            ...sobject(name),
            update: (sent: Row | Row[], ...more: unknown[]) => {
              const rows = listOf(sent);
              const refused = rows.map(
                (row) =>
                  ruleOn(row) ?? writeAsTheOrg(objectApiName, 'update', row, describes, ASKED_BY),
              );
              return write('update', rows, refused, true, more);
            },
            upsert: (sent: Row | Row[], ...more: unknown[]) => {
              const rows = listOf(sent);
              const refused = rows.map(
                (row) =>
                  ruleOn(row) ??
                  writeAsTheOrg(objectApiName, kindOf(row), row, describes, ASKED_BY),
              );
              return write('upsert', rows, refused, true, more);
            },
          }
        : sobject(name),
    _transport: {
      httpRequest: ({ body }: { body: string }) => {
        const answer = async (): Promise<Row> => {
          held.soapCalls.push(body);
          const said =
            options.soap === false
              ? 'API_DISABLED_FOR_ORG'
              : options.soapSays?.(held.soapCalls.length);
          if (said === 'unread') return envelope(200, '<updateResponse/>');
          if (said !== undefined) {
            return envelope(
              500,
              `<soapenv:Fault><faultcode>sf:${said}</faultcode><faultstring>${said}: The SOAP ` +
                'API does not take this call</faultstring></soapenv:Fault>',
            );
          }
          const { rows } = rowsOfCall(body);
          const quiet = body.includes('<m:disableFeedTracking>true</m:disableFeedTracking>');
          const key = /<m:externalIDFieldName>(\w+)</.exec(body)?.[1];
          const call = key === undefined ? 'update' : 'upsert';
          const more = key === undefined ? [] : [key];
          const refused = rows.map((row) => {
            const kind = call === 'upsert' ? kindOf(row) : 'update';
            return (
              (kind === 'create' ? namedEmpty(row) : undefined) ??
              ruleOn(row) ??
              writeAsTheOrg(objectApiName, kind, row, describes, ASKED_BY)
            );
          });
          const saved = await write(call, rows, refused, !quiet, more);
          const results = saved.map(({ id, success, created, errors }) => {
            const said = ((errors ?? []) as Row[]).map(
              (error) =>
                `<errors><message>${String(error.message)}</message><statusCode>` +
                `${String(error.statusCode)}</statusCode></errors>`,
            );
            const made = created === undefined ? '' : `<created>${String(created)}</created>`;
            return `<result>${made}<id>${String(id)}</id><success>${String(success)}</success>${said.join('')}</result>`;
          });
          return envelope(200, `<${call}Response>${results.join('')}</${call}Response>`);
        };
        return Object.assign(answer(), { stream: () => new PassThrough() });
      },
    },
  });
  return held;
}
