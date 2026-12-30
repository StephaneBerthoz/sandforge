import { PassThrough } from 'node:stream';
import type { Connection } from 'jsforce';
import { describe, expect, it } from 'vitest';

import { whatTheWriteLeft } from '../common/thrownWrite.js';
import {
  ANSWER_NOT_READ,
  fitsSoap,
  savedOf,
  updateEnvelope,
  UpdatesWithoutPost,
} from './updateWithoutPost.js';
import { jsforce } from './jsforceEntry.js';

const ID = '003000000000001AAA';
const OTHER = '003000000000002AAA';

/** A request as the client sends it. */
interface Sent {
  url: string;
  body: string;
  headers: Record<string, string>;
}

const xml = (statusCode: number, inside: string) => ({
  statusCode,
  headers: { 'content-type': 'text/xml;charset=UTF-8' },
  body:
    '<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope ' +
    'xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" ' +
    'xmlns="urn:partner.soap.sforce.com" xmlns:sf="urn:fault.partner.soap.sforce.com" ' +
    `xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><soapenv:Body>${inside}` +
    '</soapenv:Body></soapenv:Envelope>',
});
const updated = (results: string) => xml(200, `<updateResponse>${results}</updateResponse>`);
const saved = (id: string): string => `<result><id>${id}</id><success>true</success></result>`;
const fault = (code: string, message: string) =>
  xml(
    500,
    `<soapenv:Fault><faultcode>sf:${code}</faultcode><faultstring>${code}: ${message}</faultstring></soapenv:Fault>`,
  );

/** A client of an org that answers a SOAP call with `soap`, and a REST update by saving each row. */
function orgAnswering(soap: (sent: Sent) => ReturnType<typeof xml>): {
  conn: Connection;
  sent: Sent[];
} {
  const sent: Sent[] = [];
  const conn = new jsforce.Connection({
    instanceUrl: 'https://example.my.salesforce.com',
    accessToken: '00D!a&b',
    version: '66.0',
    callOptions: { client: 'SandForge' },
  });
  const answer = (request: Sent): unknown => {
    sent.push({ ...request, headers: { ...request.headers } });
    if (request.url.includes('/services/Soap/')) return soap(request);
    const { records } = JSON.parse(request.body) as { records: Array<{ id: string }> };
    return {
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(records.map(({ id }) => ({ id, success: true, errors: [] }))),
    };
  };
  conn._transport = {
    httpRequest: (request: Sent) =>
      Object.assign(
        Promise.resolve().then(() => answer(request)),
        { stream: () => new PassThrough() },
      ),
  } as never;
  return { conn, sent };
}

const followed = { follows: async () => true, log: () => {} };

describe('updateEnvelope', () => {
  it('asks for no post and no assignment rule, waives the duplicate rules, and names an emptied field before the Id', () => {
    const envelope = updateEnvelope(
      'Contact',
      [
        {
          Id: ID,
          LastName: 'O\'Neil & <Co>\r\n"x"',
          Phone: null,
          Fax: '',
          Score__c: 4,
          Vip__c: false,
        },
      ],
      { accessToken: 'a&b', client: 'SandForge' },
    );
    expect(envelope).toContain(
      '<m:DisableFeedTrackingHeader><m:disableFeedTracking>true</m:disableFeedTracking></m:DisableFeedTrackingHeader>',
    );
    expect(envelope).toContain('<m:DuplicateRuleHeader><m:allowSave>true</m:allowSave>');
    expect(envelope).not.toContain('AssignmentRuleHeader');
    expect(envelope).toContain('<m:sessionId>a&amp;b</m:sessionId>');
    expect(envelope).toContain('<m:client>SandForge</m:client>');
    expect(envelope).toContain(
      '<m:sObjects><s:type>Contact</s:type><s:fieldsToNull>Phone</s:fieldsToNull>' +
        `<s:fieldsToNull>Fax</s:fieldsToNull><s:Id>${ID}</s:Id>` +
        '<s:LastName>O\'Neil &amp; &lt;Co&gt;&#13;\n"x"</s:LastName><s:Score__c>4</s:Score__c>' +
        '<s:Vip__c>false</s:Vip__c></m:sObjects>',
    );
  });
});

describe('an upsert, and a date with its time', () => {
  it('names the field the records are found by, and no Id for a record that says none', () => {
    const envelope = updateEnvelope(
      'Contact',
      [{ Key__c: 'K&1', LastName: 'x', Phone: null }],
      { accessToken: 't' },
      { externalIdField: 'Key__c' },
    );
    expect(envelope).toContain(
      '<m:upsert><m:externalIDFieldName>Key__c</m:externalIDFieldName>' +
        '<m:sObjects><s:type>Contact</s:type><s:fieldsToNull>Phone</s:fieldsToNull>' +
        '<s:Key__c>K&amp;1</s:Key__c><s:LastName>x</s:LastName></m:sObjects></m:upsert>',
    );
    expect(fitsSoap('Contact', [{ Key__c: 'K' }], 'Key__c')).toBe(true);
    expect(fitsSoap('Contact', [{ Key__c: 0 }], 'Key__c')).toBe(true);
    // A row without its key is refused by REST in its own words.
    expect(fitsSoap('Contact', [{ Key__c: '' }], 'Key__c')).toBe(false);
  });

  it('writes the offset of a date and time field as XML does, and no text that looks like one', () => {
    const at = '2026-01-31T10:00:00.000+0000';
    const envelope = updateEnvelope(
      'Contact',
      [{ Id: ID, LastSeen__c: at, Later__c: '2026-01-31T10:00:00.000Z', Note__c: at }],
      { accessToken: 't' },
      { dateTimes: new Set(['lastseen__c', 'later__c']) },
    );
    expect(envelope).toContain('<s:LastSeen__c>2026-01-31T10:00:00.000+00:00</s:LastSeen__c>');
    expect(envelope).toContain('<s:Later__c>2026-01-31T10:00:00.000Z</s:Later__c>');
    expect(envelope).toContain(`<s:Note__c>${at}</s:Note__c>`);
  });
});

describe('fitsSoap', () => {
  it('leaves to REST what XML does not carry, a record named by a key, and a name that is none', () => {
    expect(fitsSoap('Contact', [{ Id: ID, LastName: 'Zoé 山田 🙂\t\n' }])).toBe(true);
    for (const row of [
      { Id: ID, LastName: 'a\u0001b' },
      { Id: ID, LastName: 'half a pair \uD83D' },
      { Id: ID, Account: { Key__c: '1' } },
      { Id: ID, 'Last Name': 'x' },
      { LastName: 'x' },
    ]) {
      expect(fitsSoap('Contact', [row])).toBe(false);
    }
    expect(fitsSoap('Contact><x', [{ Id: ID }])).toBe(false);
  });
});

describe('savedOf', () => {
  it('gives each row the shape REST gives it, one error or several', () => {
    const refused = {
      id: { $: { 'xsi:nil': 'true' } },
      success: 'false',
      errors: { statusCode: 'INVALID_EMAIL_ADDRESS', message: 'invalid', fields: 'Email' },
    };
    expect(savedOf({ result: [{ id: ID, success: 'true' }, refused] }, 2)).toEqual([
      { id: ID, success: true, errors: [] },
      {
        id: null,
        success: false,
        errors: [{ statusCode: 'INVALID_EMAIL_ADDRESS', message: 'invalid', fields: ['Email'] }],
      },
    ]);
  });

  it('takes an answer that does not say what became of each row as one that may have written them', () => {
    let thrown: unknown;
    try {
      savedOf({ result: { id: ID, success: 'true' } }, 2);
    } catch (err: unknown) {
      thrown = err;
    }
    expect(thrown).toMatchObject({ code: ANSWER_NOT_READ });
    expect(whatTheWriteLeft(thrown)).toBe('may-have-written');
  });
});

describe('UpdatesWithoutPost', () => {
  it('sends the rows of an object the org follows through the SOAP API, and answers as REST does', async () => {
    const { conn, sent } = orgAnswering(() =>
      updated(
        saved(ID) +
          '<result><errors xsi:type="Error"><fields>LastName</fields><message>too long</message>' +
          '<statusCode>STRING_TOO_LONG</statusCode></errors><id xsi:nil="true"/>' +
          '<success>false</success></result>',
      ),
    );
    const updates = new UpdatesWithoutPost(conn, followed);
    const answer = await updates.update('Contact', [
      { Id: ID, LastName: 'Hazelgate' },
      { Id: OTHER, LastName: 'x' },
    ]);
    expect(answer).toEqual([
      { id: ID, success: true, errors: [] },
      {
        id: null,
        success: false,
        errors: [{ statusCode: 'STRING_TOO_LONG', message: 'too long', fields: ['LastName'] }],
      },
    ]);
    expect(sent.map(({ url }) => url)).toEqual([
      'https://example.my.salesforce.com/services/Soap/u/66.0',
    ]);
    expect(sent[0].body).toContain('disableFeedTracking>true<');
    expect(sent[0].body).toContain('00D!a&amp;b');
  });

  it('sends those of an object the org does not follow, or would not describe, through REST as before', async () => {
    const { conn, sent } = orgAnswering(() => updated(''));
    const asked: string[] = [];
    const updates = new UpdatesWithoutPost(conn, {
      ...followed,
      follows: async (name) => {
        asked.push(name);
        if (name === 'Lead') throw new Error('INVALID_TYPE');
        return false;
      },
    });
    for (const name of ['Contact', 'Contact', 'Lead']) {
      expect(await updates.update(name, [{ Id: ID, LastName: 'x' }])).toMatchObject([
        { id: ID, success: true },
      ]);
    }
    // Asked once per object.
    expect(asked).toEqual(['Contact', 'Lead']);
    expect(sent.every(({ url }) => url.includes('/composite/sobjects'))).toBe(true);
    expect(sent[0].headers).toMatchObject({
      ...{ 'Sforce-Auto-Assign': 'FALSE', 'Sforce-Duplicate-Rule-Header': 'allowSave=true' },
    });
  });

  it('sends the batch once through REST when the SOAP API refuses it whole, and the next ones with it', async () => {
    const { conn, sent } = orgAnswering(() => fault('API_DISABLED_FOR_ORG', 'API is not enabled'));
    const logged: string[] = [];
    const updates = new UpdatesWithoutPost(conn, { ...followed, log: (l) => logged.push(l) });
    const rows = [{ Id: ID, LastName: 'Hazelgate' }];
    expect(await updates.update('Contact', rows)).toMatchObject([{ success: true }]);
    expect(await updates.update('Contact', rows)).toMatchObject([{ success: true }]);
    expect(sent.map(({ url }) => url.includes('/Soap/'))).toEqual([true, false, false]);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('API_DISABLED_FOR_ORG');
    expect(logged[0]).not.toContain('Hazelgate');
  });

  it('gives a call that may have written, or the end of the day’s requests, back as REST gives it', async () => {
    const dropped = orgAnswering(() => {
      throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
    });
    const rows = [{ Id: ID, LastName: 'x' }];
    const cut = await new UpdatesWithoutPost(dropped.conn, followed)
      .update('Contact', rows)
      .catch((err: unknown) => err);
    expect(whatTheWriteLeft(cut)).toBe('may-have-written');
    expect(dropped.sent).toHaveLength(1);

    const spent = orgAnswering(() => fault('REQUEST_LIMIT_EXCEEDED', 'TotalRequests exceeded'));
    const over = await new UpdatesWithoutPost(spent.conn, followed)
      .update('Contact', rows)
      .catch((err: unknown) => err);
    expect(over).toMatchObject({ errorCode: 'REQUEST_LIMIT_EXCEEDED' });
    expect(whatTheWriteLeft(over)).toBe('request-limit');
    expect(spent.sent).toHaveLength(1);
  });

  it('upserts the same way, and says which records the org created', async () => {
    const { conn, sent } = orgAnswering(() =>
      xml(
        200,
        `<upsertResponse><result><created>false</created><id>${ID}</id><success>true</success></result>` +
          `<result><created>true</created><id>${OTHER}</id><success>true</success></result></upsertResponse>`,
      ),
    );
    const updates = new UpdatesWithoutPost(conn, followed);
    const rows = [{ Key__c: '1' }, { Key__c: '2' }];
    expect(await updates.takes('Contact', rows, 'Key__c')).toBe(true);
    expect(await updates.takes('Contact', rows)).toBe(false);
    expect(await updates.upsert('Contact', 'Key__c', rows)).toEqual([
      { id: ID, success: true, created: false, errors: [] },
      { id: OTHER, success: true, created: true, errors: [] },
    ]);
    expect(sent.map(({ url }) => url)).toEqual([
      'https://example.my.salesforce.com/services/Soap/u/66.0',
    ]);
  });

  it('has the org apply its assignment rules when a call through REST would', async () => {
    const { conn, sent } = orgAnswering(() => updated(saved(ID)));
    const rules = (says: string): UpdatesWithoutPost =>
      new UpdatesWithoutPost(conn, {
        ...followed,
        headers: () => ({ 'Sforce-Auto-Assign': says }),
      });
    await rules('TRUE').update('Lead', [{ Id: ID, LastName: 'x' }]);
    await rules('FALSE').update('Lead', [{ Id: ID, LastName: 'x' }]);
    const asked =
      '<m:AssignmentRuleHeader><m:useDefaultRule>true</m:useDefaultRule></m:AssignmentRuleHeader>';
    expect(sent.map(({ body }) => body.includes(asked))).toEqual([true, false]);
  });

  it('asks REST again of the rows a duplicate rule refused alone, for the record the rule matched', async () => {
    const { conn, sent } = orgAnswering(() =>
      updated(
        saved(ID) +
          '<result><errors><message>Use one of these records?</message>' +
          '<statusCode>DUPLICATES_DETECTED</statusCode></errors><id xsi:nil="true"/>' +
          '<success>false</success></result>',
      ),
    );
    const updates = new UpdatesWithoutPost(conn, followed);
    const answer = await updates.update('Contact', [
      { Id: ID, LastName: 'x' },
      { Id: OTHER, LastName: 'y' },
    ]);
    expect(answer).toMatchObject([
      { id: ID, success: true },
      { id: OTHER, success: true },
    ]);
    expect(sent.map(({ url }) => url.includes('/Soap/'))).toEqual([true, false]);
    expect(JSON.parse(sent[1].body)).toMatchObject({ records: [{ id: OTHER, LastName: 'y' }] });
  });

  it('goes through REST for a session the SOAP API does not take', async () => {
    const { conn, sent } = orgAnswering(() => updated(saved(ID)));
    const part = (value: object): string =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    conn.accessToken = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ sub: 'x' })}.c2ln`;
    const updates = new UpdatesWithoutPost(conn, followed);
    expect(await updates.update('Contact', [{ Id: ID, LastName: 'x' }])).toMatchObject([
      { success: true },
    ]);
    expect(sent.every(({ url }) => url.includes('/composite/sobjects'))).toBe(true);
  });
});
