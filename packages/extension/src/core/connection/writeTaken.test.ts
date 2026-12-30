import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Connection } from 'jsforce';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { proxiedConnection } from './proxiedConnection.js';
import { readsByPost, wroteToTheOrg, type SentCall } from './writeTaken.js';

/*
 * The calls are jsforce's own, sent to a stand-in of the org: their method,
 * path and body are what its transport carries, not what a test supposes.
 */

const ID = '001000000000001AAA';
const JOB = '750000000000001AAA';
const API = '/services/data/v66.0';

let server: Server;
let conn: Connection;
/** The calls the transport was handed. */
let sent: SentCall[];

beforeAll(async () => {
  server = createServer((request, response) => {
    const soap = request.url?.includes('/services/Soap/') === true;
    response.writeHead(200, { 'content-type': soap ? 'text/xml' : 'application/json' });
    response.end(soap ? '<e:Envelope><e:Body><r><result/></r></e:Body></e:Envelope>' : '{}');
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  conn = await proxiedConnection(
    {
      instanceUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      accessToken: 'token',
      version: '66.0',
    },
    {},
  );
  const transport = conn._transport;
  const carry = transport.httpRequest.bind(transport);
  transport.httpRequest = (...args: Parameters<typeof carry>) => {
    sent.push(args[0]);
    return carry(...args);
  };
});

beforeEach(() => {
  sent = [];
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

/** The last call `ask` had jsforce send, whatever came of it. */
async function callOf(ask: () => unknown): Promise<SentCall> {
  await Promise.resolve()
    .then(ask)
    .catch(() => undefined);
  const call = sent.at(-1);
  if (call === undefined) throw new Error('Nothing was sent.');
  return call;
}

const OK = { statusCode: 200, body: '{}' };
const ingest = () => conn.bulk2.job('ingest', { id: JOB });

describe('a call an org answered', () => {
  const READS: ReadonlyArray<readonly [string, () => unknown]> = [
    ['a query', () => conn.query('SELECT Id FROM Account')],
    [
      'records retrieved by their ids',
      () => conn.sobject('Account').retrieve([ID, ID], { fields: ['Id'] }),
    ],
    ['the limits of the org', () => conn.request(`${API}/limits`)],
    ['the clock of the org', () => conn.soap.getServerTimestamp()],
    ['the user who runs', () => conn.soap.getUserInfo()],
    ['metadata read', () => conn.metadata.read('CustomObject', ['Account'])],
    ['metadata listed', () => conn.metadata.list({ type: 'Flow' })],
    ['metadata retrieved', () => conn.metadata.retrieve({ apiVersion: 66 })],
    ['a retrieval waited for', () => conn.metadata.checkRetrieveStatus('09S000000000001AAA')],
    ['a deployment that only checks', () => conn.metadata.deploy('UEs=', { checkOnly: true })],
    [
      'queries sent together to the Tooling API',
      () =>
        conn.request({
          method: 'POST',
          url: '/tooling/composite',
          body: JSON.stringify({
            compositeRequest: [
              { method: 'GET', url: `${API}/tooling/query?q=SELECT+Id+FROM+Flow` },
            ],
          }),
        }),
    ],
    [
      'a query job opened',
      () =>
        conn.request({
          method: 'POST',
          url: '/jobs/query',
          body: JSON.stringify({ operation: 'query', query: 'SELECT Id FROM Account' }),
        }),
    ],
    [
      'an ingest job opened, nothing sent for it yet',
      () => conn.bulk2.createJob({ operation: 'insert', object: 'Account' }).open(),
    ],
    ['an ingest job checked', () => ingest().check()],
  ];

  it.each(READS)('that is %s wrote nothing', async (_case, ask) => {
    expect(wroteToTheOrg(await callOf(ask), OK)).toBe(false);
  });

  const WRITES: ReadonlyArray<readonly [string, () => unknown]> = [
    ['a record created', () => conn.sobject('Account').create({ Name: 'Northwind' })],
    ['records created', () => conn.sobject('Account').create([{ Name: 'Northwind' }])],
    ['records updated', () => conn.sobject('Account').update([{ Id: ID, Name: 'Northwind' }])],
    ['records upserted', () => conn.sobject('Account').upsert([{ Key__c: 'a' }], 'Key__c')],
    ['a record deleted', () => conn.sobject('Account').destroy(ID)],
    ['records deleted', () => conn.sobject('Account').destroy([ID, ID])],
    ['records taken out of the recycle bin', () => conn.soap.undelete([ID])],
    ['the recycle bin emptied of records', () => conn.soap.emptyRecycleBin([ID])],
    ['metadata updated', () => conn.metadata.update('CustomObject', { fullName: 'A__c' } as never)],
    ['metadata deployed', () => conn.metadata.deploy('UEs=', { rollbackOnError: true })],
    ['an ingest job closed, for the org to run it', () => ingest().close()],
  ];

  it.each(WRITES)('that is %s wrote', async (_case, ask) => {
    const call = await callOf(ask);
    expect(wroteToTheOrg(call, OK)).toBe(true);
    expect(wroteToTheOrg(call, { statusCode: 204, body: '' })).toBe(true);
    // No answer came: it may have written.
    expect(wroteToTheOrg(call, undefined)).toBe(true);
    expect(wroteToTheOrg(call, { statusCode: 401, body: '[]' })).toBe(false);
    expect(wroteToTheOrg(call, { statusCode: 400, body: '[]' })).toBe(false);
  });

  it('that refused each record it was sent wrote nothing, and one that took a single one wrote', async () => {
    const none = JSON.stringify([
      { success: false, errors: [] },
      { success: false, errors: [] },
    ]);
    const one = JSON.stringify([
      { success: false, errors: [] },
      { id: ID, success: true },
    ]);
    const call = await callOf(() => conn.sobject('Account').create([{ Name: 'A' }, { Name: 'B' }]));
    expect(wroteToTheOrg(call, { statusCode: 200, body: none })).toBe(false);
    expect(wroteToTheOrg(call, { statusCode: 200, body: one })).toBe(true);

    const undelete = await callOf(() => conn.soap.undelete([ID]));
    const said = (success: boolean) =>
      `<result><id/><success>${String(success)}</success></result>`;
    expect(wroteToTheOrg(undelete, { statusCode: 200, body: said(false) })).toBe(false);
    expect(wroteToTheOrg(undelete, { statusCode: 200, body: said(false) + said(true) })).toBe(true);
  });

  it('that is a composite of reads and writes wrote when the org took one of its writes', async () => {
    const call = await callOf(() =>
      conn.request({
        method: 'POST',
        url: '/composite',
        body: JSON.stringify({
          allOrNone: true,
          compositeRequest: [
            { method: 'GET', url: `${API}/query?q=SELECT+Id+FROM+Account`, referenceId: 'read' },
            { method: 'POST', url: `${API}/composite/sobjects`, referenceId: 'made' },
          ],
        }),
      }),
    );
    const answered = (...statuses: number[]) => ({
      statusCode: 200,
      body: JSON.stringify({
        compositeResponse: statuses.map((httpStatusCode) => ({ httpStatusCode, body: [] })),
      }),
    });
    expect(wroteToTheOrg(call, answered(200, 201))).toBe(true);
    // Rolled back whole, as a rehearsal is: each part is answered refused.
    expect(wroteToTheOrg(call, answered(400, 400))).toBe(false);
    expect(wroteToTheOrg(call, answered(200, 400))).toBe(false);
    expect(wroteToTheOrg(call, { statusCode: 200, body: 'not JSON' })).toBe(false);
  });
});

describe('a call that goes by POST and only reads', () => {
  const composite = (methods: readonly string[], url = '/composite') =>
    conn.request({
      method: 'POST',
      url,
      body: JSON.stringify({ compositeRequest: methods.map((method) => ({ method, url: API })) }),
    });

  it.each<readonly [string, () => unknown]>([
    ['a composite of queries', () => composite(['GET', 'GET'])],
    ['one of the Tooling API', () => composite(['GET'], '/tooling/composite')],
    [
      'records retrieved by their ids',
      () => conn.sobject('Account').retrieve([ID, ID], { fields: ['Id'] }),
    ],
    ['the clock of the org', () => conn.soap.getServerTimestamp()],
    ['the user who runs', () => conn.soap.getUserInfo()],
    ['metadata read', () => conn.metadata.read('CustomObject', ['Account'])],
  ])('is %s', async (_case, ask) => {
    expect(readsByPost(await callOf(ask))).toBe(true);
  });

  it.each<readonly [string, () => unknown]>([
    ['a query, which goes by GET', () => conn.query('SELECT Id FROM Account')],
    ['a composite that writes one record among its reads', () => composite(['GET', 'PATCH'])],
    ['a composite that asks nothing', () => composite([])],
    ['a record created', () => conn.sobject('Account').create([{ Name: 'Northwind' }])],
    ['records taken out of the recycle bin', () => conn.soap.undelete([ID])],
    ['a retrieval of metadata, which opens a job', () => conn.metadata.retrieve({})],
    ['a deployment that only checks', () => conn.metadata.deploy('UEs=', { checkOnly: true })],
    [
      'an ingest job opened',
      () => conn.bulk2.createJob({ operation: 'insert', object: 'Account' }).open(),
    ],
  ])('is not %s', async (_case, ask) => {
    expect(readsByPost(await callOf(ask))).toBe(false);
  });
});
