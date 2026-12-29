import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import jsforce from 'jsforce';
import type { Connection } from 'jsforce';
import { refusedByProxy } from '../common/orgNotReached.js';
import {
  countRequests,
  IDENTITY_REQUESTS,
  isProductionTarget,
  startFirstCountAt,
  typeTarget,
  organizationRead,
  OrgUntypedError,
  untypedCauseOf,
  untypedWords,
} from './orgKindLive.js';

const ORG_ID = '00D000000000001AAA';
const USER_ID = '005000000000001AAA';
const RECORD_ID = '001000000000001AAA';
/** The identity URL a sandbox's API version root names: on the login host, not the instance's. */
const IDENTITY_URL = `https://test.salesforce.com/id/${ORG_ID}/${USER_ID}`;
const ORG_CLOCK = '2026-10-22T20:17:20.966Z';

/** An org whose Organization record says `row`, and whose edition reads `edition`. */
function org(row: Record<string, unknown> | undefined, edition?: string | Error) {
  const asked: string[] = [];
  const conn = {
    query: vi.fn(async (soql: string) => {
      asked.push(soql);
      if (soql.startsWith('SELECT OrganizationType')) {
        if (edition instanceof Error) throw edition;
        return { records: [{ OrganizationType: edition }], totalSize: 1 };
      }
      return { records: row ? [row] : [], totalSize: row ? 1 : 0 };
    }),
  } as unknown as Pick<Connection, 'query'>;
  return { conn, asked };
}

describe('what an org says it is, read live', () => {
  it('types a sandbox by its IsSandbox alone, and an org that is not one by its edition', async () => {
    await expect(typeTarget(org({ Id: ORG_ID, IsSandbox: true }).conn)).resolves.toEqual({
      id: ORG_ID,
      sandbox: true,
    });
    await expect(
      typeTarget(org({ Id: ORG_ID, IsSandbox: false }, 'Developer Edition').conn),
    ).resolves.toEqual({ id: ORG_ID, sandbox: false, edition: 'Developer Edition' });
    await expect(
      typeTarget(org({ Id: ORG_ID, IsSandbox: false }, new Error('INVALID_FIELD')).conn),
    ).resolves.toEqual({ id: ORG_ID, sandbox: false });
    await expect(typeTarget(org(undefined).conn)).rejects.toThrow('gave no Organization record');
  });

  it("takes a paid edition, and an org that names none, for a production org, as the panel's guard does", () => {
    expect(isProductionTarget({ id: ORG_ID, sandbox: false, edition: 'Enterprise Edition' })).toBe(
      true,
    );
    expect(isProductionTarget({ id: ORG_ID, sandbox: false })).toBe(true);
    expect(isProductionTarget({ id: ORG_ID, sandbox: false, edition: 'Developer Edition' })).toBe(
      false,
    );
    expect(isProductionTarget({ id: ORG_ID, sandbox: true })).toBe(false);
  });
});

describe('why an org could not be typed', () => {
  const failing = (message: string, more: Record<string, unknown> = {}) =>
    Object.assign(new Error(message), more);

  it('tells a session refused, an org that did not answer and a record the user may not read from an org that said nothing', () => {
    expect(
      untypedCauseOf(failing('Session expired or invalid', { errorCode: 'INVALID_SESSION_ID' })),
    ).toBe('auth');
    expect(untypedCauseOf(failing('socket hang up', { code: 'ECONNRESET' }))).toBe('network');
    expect(untypedCauseOf(refusedByProxy(407, 'acme.my.salesforce.com', undefined))).toBe(
      'network',
    );
    expect(
      untypedCauseOf(
        failing('INSUFFICIENT_ACCESS: insufficient access rights on object id', {
          errorCode: 'INSUFFICIENT_ACCESS',
        }),
      ),
    ).toBe('organizationRefused');
    expect(
      untypedCauseOf(failing("INVALID_TYPE: sObject type 'Organization' is not supported.")),
    ).toBe('organizationRefused');
    expect(untypedCauseOf(failing('The org gave no Organization record'))).toBeUndefined();
  });

  it('says what lets each cause be typed, in words both the page and a command line read', () => {
    const refused = failing('Session expired or invalid', { errorCode: 'INVALID_SESSION_ID' });
    expect(untypedWords('DEV-SB', refused, 'auth')).toBe(
      'DEV-SB refused the session SandForge holds for it (Session expired or invalid): ' +
        'reconnect it — Reconnect on the Organizations page, or "sf org login web --alias ' +
        'DEV-SB" for a command line, with "--instance-url https://test.salesforce.com" added for ' +
        'a sandbox or a scratch org — then try again.',
    );
    expect(untypedWords('DEV-SB', failing('socket hang up'), 'network')).toBe(
      'DEV-SB did not answer (socket hang up): try again once it answers.',
    );
    // A proxy that refused the call is not an org that will answer in a while.
    expect(
      untypedWords('DEV-SB', refusedByProxy(403, 'acme.my.salesforce.com', undefined), 'network'),
    ).toBe(
      'DEV-SB was not reached. The proxy this machine goes through refused the call to ' +
        'acme.my.salesforce.com (HTTP 403 Forbidden). Ask whoever runs that proxy to allow ' +
        '*.salesforce.com on port 443, acme.my.salesforce.com among them. Then try again.',
    );
    expect(untypedWords('DEV-SB', failing('INSUFFICIENT_ACCESS'), 'organizationRefused')).toBe(
      'DEV-SB would not show its Organization record (INSUFFICIENT_ACCESS): reading it takes ' +
        'the View Setup and Configuration permission, which the user SandForge connects as ' +
        'lacks: give it to them, or connect as a user who has it.',
    );
  });
});

describe('organizationRead', () => {
  const RECORD_REFUSED = Object.assign(new Error("sObject type 'Organization' is not supported."), {
    name: 'INVALID_TYPE',
    errorCode: 'INVALID_TYPE',
  });

  it('gives what the read answers', async () => {
    expect(await organizationRead('DEV-SB', async () => 'read')).toBe('read');
  });

  it('says the permission a refused record takes, under ORG_UNTYPED, the org’s own error kept as its cause', async () => {
    const refused = organizationRead('DEV-SB', () => Promise.reject(RECORD_REFUSED));

    await expect(refused).rejects.toBeInstanceOf(OrgUntypedError);
    await expect(refused).rejects.toMatchObject({
      code: 'ORG_UNTYPED',
      message: untypedWords('DEV-SB', RECORD_REFUSED, 'organizationRefused'),
      cause: RECORD_REFUSED,
    });
  });

  it('gives on as they came a session refused, an org that did not answer and any other failure, which other words lift', async () => {
    for (const failure of [
      Object.assign(new Error('Session expired or invalid'), { errorCode: 'INVALID_SESSION_ID' }),
      Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
      new Error('MALFORMED_QUERY: unexpected token'),
    ]) {
      await expect(organizationRead('DEV-SB', () => Promise.reject(failure))).rejects.toBe(failure);
    }
  });
});

describe('countRequests', () => {
  /** A connection whose every request the fake org answers, and what it was asked. */
  function answeredConnection(): { conn: Connection; asked: string[] } {
    const conn = new jsforce.Connection({
      instanceUrl: 'https://example.my.salesforce.com',
      accessToken: 'live-session-token',
      version: '66.0',
    });
    const asked: string[] = [];
    conn.request = (async (request: string | { url: string }) => {
      const url = typeof request === 'string' ? request : request.url;
      asked.push(url);
      if (url.includes('/query')) return { totalSize: 0, done: true, records: [] };
      if (url.endsWith('/describe')) return { name: 'Account', fields: [], childRelationships: [] };
      return [{ id: RECORD_ID, success: true, errors: [] }];
    }) as unknown as Connection['request'];
    return { conn, asked };
  }

  it('counts each request a query, a describe and a write send, whichever method sent them', async () => {
    const { conn, asked } = answeredConnection();
    const sent = countRequests(conn);

    await conn.query('SELECT Id FROM Account');
    await conn.sobject('Account').describe();
    await conn.sobject('Account').create([{ Name: 'Acme' }]);

    expect(sent()).toBe(3);
    expect(asked).toHaveLength(3);
  });

  it('counts no request for a describe the connection already holds', async () => {
    const { conn } = answeredConnection();
    const sent = countRequests(conn);

    await conn.sobject('Account').describe();
    await conn.describe$('Account');

    expect(sent()).toBe(1);
  });

  it('counts nothing sent before it was asked to', async () => {
    const { conn } = answeredConnection();
    await conn.query('SELECT Id FROM Account');

    const sent = countRequests(conn);

    expect(sent()).toBe(0);
  });

  it('counts a stand-in connection with no transport of its own by its requests alone', async () => {
    const { conn } = answeredConnection();
    const standIn = { request: conn.request.bind(conn) } as unknown as Connection;

    const sent = countRequests(standIn);
    await standIn.request('/services/data/v66.0/limits');

    expect(sent()).toBe(1);
  });

  it('counts a composite batch as many as it holds, a Tooling one of them twice, and any other composite once', async () => {
    const { conn } = answeredConnection();
    const sent = countRequests(conn);
    const batch = (...urls: string[]) =>
      conn.request({
        method: 'POST',
        url: '/services/data/v66.0/composite/batch',
        body: JSON.stringify({ batchRequests: urls.map((url) => ({ method: 'GET', url })) }),
      });

    await batch('v66.0/sobjects/Account/describe', 'v66.0/sobjects/Contact/describe');
    expect(sent()).toBe(2);
    await batch('v66.0/tooling/query?q=SELECT+Id', 'v66.0/query?q=SELECT+Id+FROM+tooling__c');
    expect(sent()).toBe(2 + 3);
    await conn.request({
      method: 'POST',
      url: '/services/data/v66.0/composite',
      body: JSON.stringify({ compositeRequest: [{ url: '/a' }, { url: '/b' }] }),
    });
    expect(sent()).toBe(2 + 3 + 1);
  });

  it('counts a composite batch whose body names no request once', async () => {
    const { conn } = answeredConnection();
    const sent = countRequests(conn);

    for (const body of ['not json', '{}', '{"batchRequests":[]}']) {
      await conn.request({ method: 'POST', url: '/services/data/v66.0/composite/batch', body });
    }

    expect(sent()).toBe(3);
  });
});

describe('countRequests, under the whole of jsforce down to the wire', () => {
  /** The SOAP envelope the partner API answers `method` with, its result inside. */
  function soapAnswer(method: string, result: string): string {
    return (
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">' +
      `<soapenv:Body><${method}Response><result>${result}</result></${method}Response>` +
      '</soapenv:Body></soapenv:Envelope>'
    );
  }

  /**
   * A connection whose transport — where every HTTP request jsforce sends ends
   * up, REST, SOAP or Bulk — the fake org answers, and the URL of each request
   * that reached it.
   */
  function wiredConnection(): { conn: Connection; wire: string[] } {
    const conn = new jsforce.Connection({
      instanceUrl: 'https://example.my.salesforce.com',
      accessToken: 'live-session-token',
      version: '66.0',
    });
    const wire: string[] = [];
    conn._transport.httpRequest = ((request: { url: string; body?: unknown }) => {
      wire.push(request.url);
      const body = typeof request.body === 'string' ? request.body : '';
      const response = request.url.includes('/services/Soap/')
        ? {
            statusCode: 200,
            headers: { 'content-type': 'text/xml;charset=UTF-8' },
            body: body.includes('<getServerTimestamp')
              ? soapAnswer('getServerTimestamp', `<timestamp>${ORG_CLOCK}</timestamp>`)
              : soapAnswer('undelete', `<id>${RECORD_ID}</id><success>true</success>`),
          }
        : {
            statusCode: 200,
            headers: { 'content-type': 'application/json;charset=UTF-8' },
            body: JSON.stringify(restAnswer(new URL(request.url).pathname)),
          };
      return Object.assign(Promise.resolve(response), { stream: () => new PassThrough() });
    }) as unknown as Connection['_transport']['httpRequest'];
    return { conn, wire };
  }

  /**
   * What the fake org answers a REST call to `path` with: the API's version
   * root names the identity URL, on the login host as a sandbox's does; the
   * identity URL names the user; the Tooling API lists no object; any other
   * call is a query that found nothing.
   */
  function restAnswer(path: string): unknown {
    if (path === '/services/data/v66.0') return { identity: IDENTITY_URL };
    if (path.startsWith('/id/')) {
      return { id: IDENTITY_URL, user_id: USER_ID, organization_id: ORG_ID };
    }
    if (path.endsWith('/tooling/sobjects')) return { encoding: 'UTF-8', sobjects: [] };
    return { totalSize: 0, done: true, records: [] };
  }

  /**
   * `conn` with each URL its `request` is given written down, and each its
   * transport sends, apart.
   */
  function watched(conn: Connection, wire: string[]): { asked: string[]; sentOn: string[] } {
    const asked: string[] = [];
    const send = conn.request.bind(conn) as Connection['request'];
    conn.request = (<R>(...args: Parameters<Connection['request']>) => {
      const [request] = args;
      asked.push(typeof request === 'string' ? request : request.url);
      return send<R>(...args);
    }) as Connection['request'];
    return { asked, sentOn: wire };
  }

  /** `url` without its query string, which may carry the session's token. */
  const pathOf = (url: string): string => url.split('?')[0] ?? url;

  it('shows the connection’s request a Tooling query and both calls of an identity, and its transport alone a SOAP call and a job’s', async () => {
    const { conn, wire } = wiredConnection();
    const { asked, sentOn } = watched(conn, wire);

    await conn.tooling.query('SELECT Id FROM FlowDefinitionView');
    await conn.identity();
    await conn.soap.getServerTimestamp();
    await conn.bulk2.createJob({ object: 'Account', operation: 'delete' }).open();

    expect(asked.map(pathOf)).toEqual([
      'https://example.my.salesforce.com/services/data/v66.0/tooling/query',
      'https://example.my.salesforce.com/services/data/v66.0',
      'https://test.salesforce.com/id/00D000000000001AAA/005000000000001AAA',
    ]);
    expect(sentOn.map(pathOf)).toEqual([
      'https://example.my.salesforce.com/services/data/v66.0/tooling/query',
      'https://example.my.salesforce.com/services/data/v66.0',
      'https://test.salesforce.com/id/00D000000000001AAA/005000000000001AAA',
      'https://example.my.salesforce.com/services/Soap/u/66.0',
      'https://example.my.salesforce.com/services/data/v66.0/jobs/ingest',
    ]);
  });

  it('counts each Tooling request twice, as the org counts it: a query, its next page and the list of its objects', async () => {
    const { conn } = wiredConnection();
    const sent = countRequests(conn);

    await conn.tooling.query('SELECT Id FROM FlowDefinitionView');
    await conn.tooling.queryMore('/services/data/v66.0/tooling/query/01g000000000001AAA-2000');
    await conn.tooling.describeGlobal();
    await conn.request('/tooling/query?q=SELECT+Id+FROM+ApexTrigger');

    // Asked live, five Tooling queries cost the org ten of its day's requests.
    expect(sent()).toBe(8);
  });

  it('counts an identity once, its call to the identity URL on the login host for nothing, as the org does', async () => {
    const { conn, wire } = wiredConnection();
    const sent = countRequests(conn);

    await conn.identity();

    // Two calls went out; the org counted the version root's alone.
    expect(wire).toHaveLength(2);
    expect(sent()).toBe(1);
    // What an emptying's estimate prices it at.
    expect(IDENTITY_REQUESTS).toBe(1);
  });

  it('counts an identity URL on the instance’s own host, and any other path on the login host, which no live count has cleared', async () => {
    const { conn } = wiredConnection();
    const sent = countRequests(conn);

    await conn.request(
      'https://example.my.salesforce.com/id/00D000000000001AAA/005000000000001AAA?format=json',
    );
    await conn.request('https://test.salesforce.com/id/x?format=json');

    expect(sent()).toBe(2);
  });

  it('starts the first count of a connection at what was sent the org for it before it was made, and no later count', async () => {
    const { conn } = wiredConnection();
    startFirstCountAt(conn, 3);

    const first = countRequests(conn);
    const second = countRequests(conn);
    await conn.query('SELECT Id FROM Account');

    expect(first()).toBe(4);
    expect(second()).toBe(1);
  });

  it('starts the first count of a stand-in with no request of its own there too', () => {
    const standIn = {} as Connection;
    startFirstCountAt(standIn, 3);

    expect(countRequests(standIn)()).toBe(3);
    expect(countRequests(standIn)()).toBe(0);
  });

  it("counts the org's clock and an undelete, which jsforce sends over SOAP past the connection's request, once each", async () => {
    const { conn, wire } = wiredConnection();
    const sent = countRequests(conn);

    await conn.query('SELECT Id FROM Account');
    const clock = await conn.soap.getServerTimestamp();
    const undeleted = await conn.soap.undelete([RECORD_ID]);

    expect(clock.timestamp).toBe(ORG_CLOCK);
    expect(undeleted).toEqual([{ id: RECORD_ID, success: true, errors: [] }]);
    expect(wire).toHaveLength(3);
    expect(wire.filter((url) => url.includes('/services/Soap/u/66.0'))).toHaveLength(2);
    // One per request the org received: the query once, though it too
    // reached the transport, and each SOAP call once.
    expect(sent()).toBe(3);
  });

  /**
   * A connection whose transport answers a Bulk API 2.0 delete job as the
   * org does, call by call, its job in progress at the first read of its
   * state and complete at the second, and the URL of each call that reached
   * it.
   */
  function bulkConnection(): { conn: Connection; wire: string[] } {
    const conn = new jsforce.Connection({
      instanceUrl: 'https://example.my.salesforce.com',
      accessToken: 'live-session-token',
      version: '66.0',
    });
    const wire: string[] = [];
    const job = { id: '750000000000001AAA', operation: 'delete', object: 'Account' };
    let reads = 0;
    conn._transport.httpRequest = ((request: { method: string; url: string }) => {
      wire.push(`${request.method} ${request.url}`);
      const json = (body: unknown) => ({
        statusCode: 200,
        headers: { 'content-type': 'application/json;charset=UTF-8' },
        body: JSON.stringify(body),
      });
      const csv = (body: string) => ({
        statusCode: 200,
        headers: { 'content-type': 'text/csv' },
        body,
      });
      const path = new URL(request.url).pathname;
      const response = path.endsWith('/successfulResults')
        ? csv(`"sf__Id","sf__Created","Id"\n"${RECORD_ID}","false","${RECORD_ID}"\n`)
        : path.endsWith('/failedResults')
          ? csv('"sf__Id","sf__Error","Id"\n')
          : path.endsWith('/unprocessedrecords')
            ? csv('"Id"\n')
            : path.endsWith('/batches')
              ? { statusCode: 201, headers: {}, body: '' }
              : request.method === 'GET' && path.endsWith(job.id)
                ? json({ ...job, state: ++reads < 2 ? 'InProgress' : 'JobComplete' })
                : request.method === 'PATCH'
                  ? json({ ...job, state: 'UploadComplete' })
                  : json({ ...job, state: 'Open' });
      return Object.assign(Promise.resolve(response), { stream: () => new PassThrough() });
    }) as unknown as Connection['_transport']['httpRequest'];
    return { conn, wire };
  }

  it("counts each call of a Bulk API 2.0 job, which jsforce sends past the connection's request, once each", async () => {
    const { conn, wire } = bulkConnection();
    const sent = countRequests(conn);

    const job = conn.bulk2.createJob({ object: 'Account', operation: 'delete' });
    await job.open();
    await job.uploadData([{ Id: RECORD_ID }]);
    await job.close();
    await job.check();
    await job.check();
    const results = await job.getAllResults();

    expect(results.successfulResults).toHaveLength(1);
    // Opened, its CSV sent, closed, its state read twice, its results read
    // three ways: eight calls the org counts, the record none.
    expect(wire).toHaveLength(8);
    expect(sent()).toBe(8);
  });

  it("counts a job's call sent through the connection's request once, though it reaches the transport too", async () => {
    const { conn, wire } = bulkConnection();
    const sent = countRequests(conn);

    await conn.request('/services/data/v66.0/jobs/ingest/750000000000001AAA');
    await conn.request('/jobs/ingest/750000000000001AAA');

    expect(wire).toHaveLength(2);
    expect(sent()).toBe(2);
  });
});
