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
 * Lives under `src/test/`: a helper, not a suite.
 */

import { PassThrough } from 'node:stream';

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
  /** Whether the SOAP API takes the calls; refused whole otherwise. */
  soap?: boolean;
  /** The posts it refuses to delete. */
  refuses?: (post: FollowedPost) => boolean;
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

/** The rows of an `update` call of the SOAP API: the emptied fields null, the others their text. */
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
  const changesOf = (rows: readonly Row[]): FollowedPost['changes'][] =>
    rows.map((row) => {
      const before = recordOf(String(row.Id)) ?? {};
      return Object.keys(row)
        .filter((field) => options.fields.includes(field) && before[field] !== row[field])
        .map((field) => ({
          FieldName: `${objectApiName}.${field}`,
          OldValue: before[field] ?? null,
          NewValue: row[field] ?? null,
        }));
    });
  const sobject = conn.sobject;
  const write = async (rows: Row[], posts: boolean, more: unknown[]): Promise<Row[]> => {
    const changes = changesOf(rows);
    const answer = (await sobject(objectApiName).update(rows, ...more)) as Row[];
    rows.forEach((row, i) => {
      if (posts && answer[i]?.success === true && changes[i].length > 0) {
        held.post({ ParentId: String(row.Id), changes: changes[i] });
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
      if (name === 'FeedItem') return { name, deletable: true, fields: [] };
      const described = await describe(name);
      if (name !== objectApiName) return described;
      const children = described.childRelationships ?? [];
      const feeds = { childSObject: feed, field: 'ParentId', relationshipName: 'Feeds' };
      return { ...described, feedEnabled: true, childRelationships: [...children, feeds] };
    },
    query: async (soql: string, ...more: unknown[]) => {
      if (!new RegExp(`\\) FROM (?:FeedItem|${feed}) `).test(soql)) return query(soql, ...more);
      held.statements.push(soql);
      const parents = listIn(soql, 'ParentId');
      const after = /\bId > '(\w+)'/.exec(soql)?.[1] ?? '';
      const type = /\bType = '(\w+)'/.exec(soql)?.[1];
      const records = held.posts
        .filter((post) => type === undefined || post.Type === type)
        .filter((post) => parents === undefined || parents.includes(post.ParentId))
        .filter((post) => post.Id > after)
        .slice(0, Number(/LIMIT (\d+)/.exec(soql)?.[1] ?? '2000'))
        .map(({ Id, CommentCount, changes }) => ({
          ...{ Id, CommentCount },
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
            update: (rows: Row | Row[], ...more: unknown[]) =>
              write(Array.isArray(rows) ? rows : [rows], true, more),
          }
        : sobject(name),
    _transport: {
      httpRequest: ({ body }: { body: string }) => {
        const answer = async (): Promise<Row> => {
          held.soapCalls.push(body);
          if (options.soap === false) {
            const said = 'API_DISABLED_FOR_ORG';
            return envelope(
              500,
              `<soapenv:Fault><faultcode>sf:${said}</faultcode><faultstring>${said}: The SOAP ` +
                'API is not enabled for this org</faultstring></soapenv:Fault>',
            );
          }
          const { rows } = rowsOfCall(body);
          const quiet = body.includes('<m:disableFeedTracking>true</m:disableFeedTracking>');
          const saved = await write(rows, !quiet, []);
          const results = saved.map(({ id, success, errors }) => {
            const said = ((errors ?? []) as Row[]).map(
              (error) =>
                `<errors><message>${String(error.message)}</message><statusCode>` +
                `${String(error.statusCode)}</statusCode></errors>`,
            );
            return `<result><id>${String(id)}</id><success>${String(success)}</success>${said.join('')}</result>`;
          });
          return envelope(200, `<updateResponse>${results.join('')}</updateResponse>`);
        };
        return Object.assign(answer(), { stream: () => new PassThrough() });
      },
    },
  });
  return held;
}
