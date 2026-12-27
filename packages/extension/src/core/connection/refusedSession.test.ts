import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { proxiedConnection } from './proxiedConnection.js';
import {
  forgetRefusedSessions,
  hasWritten,
  hearRefusedSession,
  noteRefusedSession,
  noteTakenSession,
  refusedSession,
} from './refusedSession.js';

/** What the org answers its next calls, the last one for every call after. */
interface Answer {
  status: number;
  type: string;
  body: string;
}

const EMPTY: Answer = {
  status: 200,
  type: 'application/json',
  body: '{"totalSize":0,"done":true,"records":[]}',
};
const REFUSED: Answer = {
  status: 401,
  type: 'application/json',
  body: '[{"message":"Session expired or invalid","errorCode":"INVALID_SESSION_ID"}]',
};

let server: Server;
let answers: Answer[];

/** A connection of jsforce's own, to the stand-in of the org. */
function aConnection(): Promise<Connection> {
  const { port } = server.address() as AddressInfo;
  return proxiedConnection(
    { instanceUrl: `http://127.0.0.1:${port}`, accessToken: 'token', version: '66.0' },
    {},
  );
}

beforeEach(async () => {
  forgetRefusedSessions();
  answers = [EMPTY];
  server = createServer((_request, response) => {
    const { status, type, body } = answers.length > 1 ? answers.shift()! : answers[0]!;
    response.writeHead(status, { 'content-type': type });
    response.end(body);
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
});

afterEach(() => {
  forgetRefusedSessions();
  server.closeAllConnections();
  server.close();
});

describe('a session an org stops taking while it is used', () => {
  it('is heard on the call it refuses, before that call fails as it did', async () => {
    const heard = vi.fn();
    const conn = hearRefusedSession(await aConnection(), heard);
    answers = [EMPTY, REFUSED];

    await conn.query('SELECT Id FROM Account');
    expect(heard).not.toHaveBeenCalled();

    const heardWhenItFailed = await conn.query('SELECT Id FROM Account').then(
      () => 'answered',
      (err: Error) => ({ said: err.message, heard: heard.mock.calls.length }),
    );
    expect(heardWhenItFailed).toEqual({ said: 'Session expired or invalid', heard: 1 });
  });

  it('is heard of a SOAP call, whose fault comes under HTTP 500', async () => {
    const heard = vi.fn();
    const conn = hearRefusedSession(await aConnection(), heard);
    answers = [
      {
        status: 500,
        type: 'text/xml',
        body:
          '<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope ' +
          'xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" ' +
          'xmlns:sf="urn:fault.partner.soap.sforce.com"><soapenv:Body><soapenv:Fault>' +
          '<faultcode>sf:INVALID_SESSION_ID</faultcode><faultstring>INVALID_SESSION_ID: Invalid ' +
          'Session ID found in SessionHeader</faultstring></soapenv:Fault></soapenv:Body>' +
          '</soapenv:Envelope>',
      },
    ];
    await expect(conn.soap.getServerTimestamp()).rejects.toThrow();
    expect(heard).toHaveBeenCalled();
  });

  it('is heard of the Bulk API 1.0, which refuses it under HTTP 400 in a word of its own', async () => {
    const heard = vi.fn();
    const conn = hearRefusedSession(await aConnection(), heard);
    answers = [
      {
        status: 400,
        type: 'application/xml',
        body:
          '<?xml version="1.0" encoding="UTF-8"?><error ' +
          'xmlns="http://www.force.com/2009/06/asyncapi/dataload"><exceptionCode>InvalidSessionId' +
          '</exceptionCode><exceptionMessage>Unable to find session</exceptionMessage></error>',
      },
    ];
    const job = conn.bulk.createJob('Account', 'insert');
    job.on('error', () => undefined);
    await expect(job.open()).rejects.toThrow();
    expect(heard).toHaveBeenCalled();
  });

  it('is not heard of a call the org refused for another reason, nor of one that never reached it', async () => {
    const heard = vi.fn();
    const conn = hearRefusedSession(await aConnection(), heard);
    answers = [
      {
        status: 400,
        type: 'application/json',
        body: '[{"message":"No such column","errorCode":"INVALID_FIELD"}]',
      },
    ];
    await expect(conn.query('SELECT Nope FROM Account')).rejects.toThrow('No such column');
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
    // A POST, which jsforce does not send again when the network fails.
    await expect(conn.requestPost('/composite', {})).rejects.toThrow();
    expect(heard).not.toHaveBeenCalled();
  });

  it('leaves a connection with no transport as it is', () => {
    const conn = { query: vi.fn() };
    expect(hearRefusedSession(conn, vi.fn())).toBe(conn);
    expect(Object.keys(conn)).toEqual(['query']);
  });
});

describe('a write an org took, on the connection that sent it', () => {
  const json = (status: number, body: unknown): Answer => ({
    status,
    type: 'application/json',
    body: JSON.stringify(body),
  });
  const ID = '001000000000001AAA';

  it('is noted once the org took it, and not before: neither its reads nor a refused record', async () => {
    const conn = hearRefusedSession(await aConnection(), vi.fn());
    await conn.query('SELECT Id FROM Account');
    answers = [json(200, [{ success: false, errors: [{ message: 'No', statusCode: 'X' }] }])];
    await conn.sobject('Account').create([{ Name: 'Northwind' }]);
    answers = [json(400, [{ message: 'No such column', errorCode: 'INVALID_FIELD' }])];
    await expect(conn.sobject('Account').create({ Nope: 1 })).rejects.toThrow('No such column');
    answers = [REFUSED];
    await expect(conn.sobject('Account').create({ Name: 'Northwind' })).rejects.toThrow();
    expect(hasWritten()).toBe(false);

    answers = [json(200, [{ id: ID, success: true, errors: [] }])];
    await conn.sobject('Account').create([{ Name: 'Northwind' }]);
    expect(hasWritten()).toBe(true);
    forgetRefusedSessions();
    expect(hasWritten()).toBe(false);
  });

  it('is taken for made when no answer came to a call that asks for one', async () => {
    const conn = hearRefusedSession(await aConnection(), vi.fn());
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
    await expect(conn.requestPost('/composite', { compositeRequest: [] })).rejects.toThrow();
    expect(hasWritten()).toBe(false);
    await expect(conn.requestPost('/sobjects/Account', { Name: 'Northwind' })).rejects.toThrow();
    expect(hasWritten()).toBe(true);
  });
});

describe('the org named for an error that says a session was refused, and not which', () => {
  const FIRST = { org: 'org-1', alias: 'SRC', renewal: 'Reconnect it.' };
  const SECOND = { org: 'org-2', alias: 'DEV', renewal: 'Reconnect it.' };

  it('is none when no org refused one', () => {
    expect(refusedSession()).toBeUndefined();
  });

  it('is the one that refused it last, of the two a run reached', () => {
    noteRefusedSession(FIRST, 1_000);
    noteRefusedSession(SECOND, 2_000);
    expect(refusedSession(3_000)?.alias).toBe('DEV');
    noteRefusedSession(FIRST, 4_000);
    expect(refusedSession(5_000)?.alias).toBe('SRC');
  });

  it('is kept once the session was renewed, and said to be', () => {
    noteRefusedSession(FIRST);
    expect(refusedSession()).toEqual({ ...FIRST, renewed: false });
    noteTakenSession('org-2');
    expect(refusedSession()?.renewed).toBe(false);
    noteTakenSession('org-1');
    expect(refusedSession()).toEqual({ ...FIRST, renewed: true });
    // The session it was renewed to ended too.
    noteRefusedSession(FIRST);
    expect(refusedSession()?.renewed).toBe(false);
  });

  it('is none ten minutes after the refusal: an error said then is of another one', () => {
    noteRefusedSession(FIRST, 0);
    expect(refusedSession(10 * 60_000)?.alias).toBe('SRC');
    expect(refusedSession(10 * 60_000 + 1)).toBeUndefined();
  });
});
