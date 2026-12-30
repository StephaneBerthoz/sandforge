/**
 * An org that answers over the network as Salesforce does, and whose
 * connection drops: before it does what a call asks, or after, its answer
 * lost. Every update and delete of the product goes through such a connection
 * (`proxiedConnection.ts`, `cli/sfSession.ts`).
 *
 * What it reads and writes it asks of the real org's describes
 * (`realDescribes.ts`), and refuses as the org does unless told to survey.
 *
 * It dates each change as the org does, to the second, by the user who made
 * it; what it deletes or brings back too. An update that carries
 * `If-Unmodified-Since` is refused the records dated later, alone. A file link deleted is in no read,
 * not even of the recycle bin.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Connection } from 'jsforce';
import { CHANGED_SINCE_REFUSAL } from '../core/common/updateUnlessChanged.js';
import { proxiedConnection } from '../core/connection/proxiedConnection.js';
import { orgOverTls } from './companyProxy.js';
import { writeAsTheOrg } from './realDescribes.js';
import { readAsTheOrg } from './realReads.js';

/** Who asks the real describes, as their survey names it. */
const ASKED_BY = { fake: 'dropping' };

export type Row = Record<string, unknown>;
/**
 * How a call is dropped: nothing of it done, or done and its answer lost; or
 * the edge answers in the place of the org that it is unavailable.
 */
export type Drop = 'before' | 'after' | 'unavailable';

/** When someone changes a record, in milliseconds from now: well after what the test sends. */
export const LATER = 60_000;

/** The user the calls are made as, and one who works in the org meanwhile. */
export const RUN_USER = '005000000000001AAA';
export const COLLEAGUE = '005000000000002AAA';

/** A date of the org, `ms` from now: to the second, as the org dates. */
export const on = (ms: number): string =>
  new Date(Math.floor((Date.now() + ms) / 1_000) * 1_000).toISOString().replace('Z', '+0000');

/** What the org dates of a change made `ms` from now by `user`. */
export const changedOn = (ms: number, user = COLLEAGUE): Row => ({
  LastModifiedDate: on(ms),
  LastModifiedById: user,
  SystemModstamp: on(ms),
});

/** The objects it holds, by the first characters of their ids. */
const PREFIXES: Readonly<Record<string, string>> = {
  Account: '001',
  ContentDocumentLink: '06A',
  KnowledgeArticleVersion: 'ka0',
};
const FILE_LINK_PREFIX = '06A';

/** What it answers of a record it does not hold. */
const GONE = { statusCode: 'ENTITY_IS_DELETED', message: 'entity is deleted', fields: [] };

/** What its calls sign in with. */
const TOKEN = 'token';

/** `body` as the SOAP API answers it. */
const soapAnswer = (body: string): string =>
  '<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.' +
  'xmlsoap.org/soap/envelope/" xmlns="urn:partner.soap.sforce.com" xmlns:xsi="http://www.w3.' +
  `org/2001/XMLSchema-instance"><soapenv:Body>${body}</soapenv:Body></soapenv:Envelope>`;

/** Who the session is, and its org: a read, which no drop is meant for. */
const WHO = soapAnswer(
  `<getUserInfoResponse><result><organizationId>00D000000000001AAA</organizationId><userId>` +
    `${RUN_USER}</userId></result></getUserInfoResponse>`,
);

/** The object a row of a collection says it is of. */
const typeOf = (row: Row): string => String((row['attributes'] as Row | undefined)?.['type']);

/** The values a row gives its record. */
function valuesOf(row: Row): Row {
  const values = { ...row };
  delete values['id'];
  delete values['attributes'];
  return values;
}

/** An org holding `records`, whose next writes drop as `drops` says, one each; `meanwhile` is what someone does then. */
export class DroppingOrg {
  readonly calls: string[] = [];
  drops: Drop[] = [];
  meanwhile?: (records: Map<string, Row>) => void;
  /** Of an object without them, a read of these columns is refused. */
  lacking: string[] = [];
  /** The records another write holds: their next write is refused for the lock, once, and `meanwhile` comes then. */
  readonly locked = new Set<string>();
  /** What the next reads are refused with, one each: a status, and a code of the API. */
  refusedReads: Array<[number, string]> = [];
  readonly records = new Map<string, Row>();
  readonly bin = new Map<string, Row>();
  /** What the bin was emptied of: read deleted still, and brought back by nothing. */
  readonly emptied = new Set<string>();

  constructor(...rows: Row[]) {
    for (const row of rows) this.records.set(String(row['Id']), { ...changedOn(-LATER), ...row });
  }

  answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    let text = '';
    for await (const chunk of request) text += String(chunk);
    const url = new URL(request.url ?? '', 'https://org');
    const method = String(request.method);
    if (url.pathname.includes('/Soap/')) {
      const said = text.includes('getUserInfo') ? WHO : this.undelete(text);
      if (said === undefined) return void request.socket.destroy();
      response.writeHead(200, { 'content-type': 'text/xml;charset=utf-8' });
      return void response.end(said);
    }
    const [status, body] =
      method === 'GET'
        ? this.read(url, request.headers.authorization)
        : url.pathname.endsWith('/composite')
          ? this.together(JSON.parse(text) as Row, request.headers.authorization)
          : this.write(
              method,
              url,
              text === '' ? {} : JSON.parse(text),
              Date.parse(String(request.headers['if-unmodified-since'])),
            );
    if (status === 0) return void request.socket.destroy();
    const page = typeof body === 'string';
    response.writeHead(status, { 'content-type': page ? 'text/html' : 'application/json' });
    response.end(page ? body : body === undefined ? '' : JSON.stringify(body));
  };

  private read(url: URL, signedAs?: string): [number, unknown] {
    const refusal =
      signedAs === `Bearer ${TOKEN}`
        ? this.refusedReads.shift()
        : ([401, 'INVALID_SESSION_ID'] as const);
    if (refusal) return [refusal[0], [{ errorCode: refusal[1], message: 'Not now.' }]];
    if (url.pathname.endsWith('/sobjects')) {
      const sobjects = Object.entries(PREFIXES).map(([name, keyPrefix]) => ({
        name,
        keyPrefix,
        queryable: true,
      }));
      return [200, { sobjects }];
    }
    const soql = url.searchParams.get('q');
    if (soql === null) {
      return [200, { identity: `https://login.salesforce.com/id/00D000000000001AAA/${RUN_USER}` }];
    }
    this.calls.push(soql.replace(/WHERE.*/, '').trim());
    const fields = /SELECT (.*) FROM/.exec(soql)?.[1].split(', ') ?? [];
    const lacking = fields.find((field) => this.lacking.includes(field));
    if (lacking) {
      return [400, [{ errorCode: 'INVALID_FIELD', message: `No such column '${lacking}'` }]];
    }
    const refused = readAsTheOrg(soql, {}, ASKED_BY);
    if (refused) return [400, [{ errorCode: refused.name, message: refused.message }]];
    const ids = [...soql.matchAll(/'(\w+)'/g)].map(([, id]) => id);
    const by = /WHERE (\w+)/.exec(soql)?.[1] ?? 'Id';
    const live = [...this.records.values()].map((row): Row => ({ ...row, IsDeleted: false }));
    const deleted = [...this.bin.values()].map((row): Row => ({ ...row, IsDeleted: true }));
    const records = (url.pathname.endsWith('/queryAll') ? [...live, ...deleted] : live)
      .filter((row) => ids.includes(String(row[by])))
      .filter((row) => !soql.includes('IsDeleted = true') || row['IsDeleted'] === true)
      .map((row) => Object.fromEntries(fields.map((field) => [field, row[field] ?? null])));
    return [200, { totalSize: records.length, done: true, records }];
  }

  /** A composite of reads, each answered at its place, dropped as a write is. */
  private together(body: Row, signedAs?: string): [number, unknown?] {
    this.calls.push('POST composite');
    const drop = this.drops.shift();
    if (drop === 'unavailable') return [503, '<html><body>Service Unavailable</body></html>'];
    if (drop !== undefined) return [0];
    const parts = body['compositeRequest'] as Array<{ url: string; referenceId: string }>;
    const compositeResponse = parts.map(({ url, referenceId }) => {
      const [httpStatusCode, answer] = this.read(new URL(url, 'https://org'), signedAs);
      return { httpStatusCode, referenceId, httpHeaders: {}, body: answer };
    });
    return [200, { compositeResponse }];
  }

  /** The SOAP API, whose undelete is served, and who the session is ({@link WHO}). */
  private undelete(message: string): string | undefined {
    const ids = [...message.matchAll(/<ns1:ids>(\w+)</g)].map(([, id]) => id);
    this.calls.push(`undelete ${ids.join(' ')}`);
    const drop = this.drops.shift();
    if (drop === 'before') {
      this.meanwhile?.(this.records);
      return undefined;
    }
    const results = ids.map((id) => {
      const row = this.emptied.has(id) ? undefined : this.bin.get(id);
      if (row) this.bin.delete(id);
      if (row) this.records.set(id, { ...row, SystemModstamp: on(0) });
      return row
        ? `<result><id>${id}</id><success>true</success></result>`
        : '<result><errors><message>Entity is not in the recycle bin</message><statusCode>' +
            'UNDELETE_FAILED</statusCode></errors><id xsi:nil="true"/><success>false</success></result>';
    });
    if (drop === 'after') {
      this.meanwhile?.(this.records);
      return undefined;
    }
    return soapAnswer(`<undeleteResponse>${results.join('')}</undeleteResponse>`);
  }

  private write(method: string, url: URL, body: Row, since: number): [number, unknown?] {
    const article = /masterVersions\/(\w+)$/.exec(url.pathname)?.[1];
    if (article) return this.publish(article);
    const [, type, one] = /sobjects\/(\w+)\/(\w+)$/.exec(url.pathname) ?? [];
    const rows = one ? [{ id: one, ...body }] : ((body['records'] as Row[] | undefined) ?? []);
    const ids = url.searchParams.get('ids')?.split(',') ?? (one ? [one] : []);
    this.calls.push(
      `${method} ${(method === 'DELETE' ? ids : rows.map(({ id }) => id)).join(' ')}`,
    );
    const drop = this.drops.shift();
    if (drop === 'unavailable') {
      this.meanwhile?.(this.records);
      return [503, '<html><body>Service Unavailable</body></html>'];
    }
    if (drop !== 'before') {
      const answers =
        method === 'POST'
          ? rows.map((row) => this.insert(row))
          : method === 'DELETE'
            ? ids.map((id) => this.remove(id))
            : rows.map((row) => this.update(row, type, since));
      if (drop === undefined) {
        const [first] = answers;
        if (!one) return [200, answers];
        const refused = (first['errors'] as Row[])[0];
        return refused
          ? [404, [{ errorCode: refused['statusCode'], message: refused['message'] }]]
          : [204];
      }
    }
    this.meanwhile?.(this.records);
    return [0];
  }

  /** Publish the draft `id`; refused once it is published. */
  private publish(id: string): [number, unknown?] {
    this.calls.push(`publish ${id}`);
    const drop = this.drops.shift();
    const row = this.records.get(id) ?? {};
    const draft = row['PublishStatus'] === 'Draft';
    if (drop !== 'before' && draft) this.records.set(id, { ...row, PublishStatus: 'Online' });
    if (drop !== undefined) return [0];
    return draft ? [204] : [400, [{ errorCode: 'INVALID_OPERATION', message: 'Not a draft.' }]];
  }

  private insert(row: Row): Row {
    const refused = writeAsTheOrg(typeOf(row), 'create', valuesOf(row), {}, ASKED_BY);
    if (refused) return { success: false, errors: [refused] };
    const file = row['ContentDocumentId'];
    const linked = [...this.records.values()].some(
      (held) =>
        held['ContentDocumentId'] === file && held['LinkedEntityId'] === row['LinkedEntityId'],
    );
    if (file !== undefined && linked) {
      const message = `Document with ID: ${String(file)} is already linked with the entity`;
      const twice = { statusCode: 'DUPLICATE_VALUE', message, fields: [] };
      return { success: false, errors: [twice] };
    }
    const prefix = PREFIXES[typeOf(row)] ?? '001';
    const id = `${prefix}000000000${String(100 + this.records.size)}AAA`;
    this.records.set(id, { ...row, Id: id, ...changedOn(0, RUN_USER) });
    return { id, success: true, errors: [] };
  }

  private update(row: Row, type = typeOf(row), since = Number.NaN): Row {
    const { id } = row;
    if (Date.parse(String(this.records.get(String(id))?.['LastModifiedDate'])) > since) {
      return { id, success: false, errors: [{ ...CHANGED_SINCE_REFUSAL, fields: [] }] };
    }
    const values = valuesOf(row);
    const held = this.records.get(String(id));
    const lock = this.lockOn(String(id));
    if (lock) return lock;
    const refused = held ? writeAsTheOrg(type, 'update', values, {}, ASKED_BY) : GONE;
    if (refused) return { id, success: false, errors: [refused] };
    this.records.set(String(id), {
      ...held,
      ...values,
      ...changedOn(0, RUN_USER),
    });
    return { id, success: true, errors: [] };
  }

  /** What it refuses a write of `id` with while another write holds it. */
  private lockOn(id: string): Row | undefined {
    if (!this.locked.delete(id)) return undefined;
    this.meanwhile?.(this.records);
    const message = 'unable to obtain exclusive access to this record';
    return { id, success: false, errors: [{ statusCode: 'UNABLE_TO_LOCK_ROW', message }] };
  }

  private remove(id: string): Row {
    const lock = this.lockOn(id);
    if (lock) return lock;
    const row = this.records.get(id);
    if (row) {
      this.records.delete(id);
      if (!id.startsWith(FILE_LINK_PREFIX)) this.bin.set(id, { ...row, ...changedOn(0, RUN_USER) });
      return { id, success: true, errors: [] };
    }
    return { id, success: false, errors: [GONE] };
  }
}

/** A connection of the product to `org`, and what closes it. */
export async function connectionTo(
  org: DroppingOrg,
): Promise<{ conn: Connection; close: () => void }> {
  const served = await orgOverTls((request, response) => void org.answer(request, response));
  const conn = await proxiedConnection(
    { instanceUrl: `https://127.0.0.1:${served.port}`, accessToken: TOKEN, version: '66.0' },
    {},
  );
  return { conn, close: () => served.close() };
}

/**
 * `setTimeout` with the waits between two sends over at once, and the half
 * hour jsforce gives a call as it is.
 */
export function shortWaits(real: typeof setTimeout = globalThis.setTimeout): typeof setTimeout {
  return ((then: () => void, ms = 0) =>
    real(then, ms < 60_000 ? Math.min(ms, 1) : ms)) as typeof setTimeout;
}
