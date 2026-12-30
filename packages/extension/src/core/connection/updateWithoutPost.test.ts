import { PassThrough } from 'node:stream';
import type { Connection } from 'jsforce';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { shortWaits } from '../../test/droppingOrg.js';
import { restAndSoapOrg } from '../../test/restAndSoapOrg.js';
import { whatTheWriteLeft } from '../common/thrownWrite.js';
import { CHANGED_SINCE_REFUSAL } from '../common/updateUnlessChanged.js';
import { RunFileLineError } from '../engine/callLines.js';
import { inItsOwnRun, stopsThisRun } from '../engine/runStop.js';
import { tellingSendsAgain } from '../engine/sameSentTwice.js';
import {
  ANSWER_NOT_READ,
  callsOf,
  fitsSoap,
  savedOf,
  updateEnvelope,
  UpdatesWithoutPost,
} from './updateWithoutPost.js';
import { jsforce } from './jsforceEntry.js';
import { soapFieldsOf } from './soapValues.js';

const ID = '003000000000001AAA';
const OTHER = '003000000000002AAA';

/** A request as the client sends it. */
interface Sent {
  url: string;
  body: string;
  headers: Record<string, string>;
}

interface OrgSays {
  /** The records someone changed since the date a REST update is held to. */
  refuses?: string[];
  /** The rows a query returns. */
  reads?: (soql: string) => object[];
  /** What a REST update throws. */
  fails?: { errorCode?: string; code?: string; message?: string };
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

/**
 * A client of an org that answers a SOAP call with `soap`, a REST update by
 * saving each row but those of `refuses`, and a read with `reads`.
 */
function orgAnswering(
  soap: (sent: Sent) => ReturnType<typeof xml>,
  { refuses = [], reads = () => [], fails }: OrgSays = {},
): {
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
    const { url } = request;
    if (url.includes('/services/Soap/')) return soap(request);
    const json = (body: unknown) => ({
      statusCode: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (url.includes('/query?q=')) {
      return json({ records: reads(decodeURIComponent(url.split('?q=')[1])) });
    }
    if (url.endsWith('/services/data/v66.0/')) {
      return json({ identity: 'https://login.example.com/id/00D000000000001/005000000000001' });
    }
    if (fails) throw Object.assign(new Error(fails.message ?? 'cut'), fails);
    const { records } = JSON.parse(request.body) as { records: Array<{ id: string }> };
    return json(
      records.map(({ id }) =>
        refuses.includes(id)
          ? { id, success: false, errors: [CHANGED_SINCE_REFUSAL] }
          : { id, success: true, errors: [] },
      ),
    );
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
      {
        fields: soapFieldsOf({
          fields: ['LastSeen__c', 'Later__c'].map((name) => ({ name, type: 'datetime' })),
        }),
      },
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
      { Id: ID, Account__r: null },
      { Id: ID, 'Last Name': 'x' },
      { LastName: 'x' },
    ]) {
      expect(fitsSoap('Contact', [row])).toBe(false);
    }
    expect(fitsSoap('Contact><x', [{ Id: ID }])).toBe(false);
  });

  it('leaves to REST a value that is not of the type of its field, where the type is known', () => {
    const row = { Id: ID, Birthdate: '31/01/1990' };
    const fields = soapFieldsOf({ fields: [{ name: 'Birthdate', type: 'date' }] });
    expect(fitsSoap('Contact', [row])).toBe(true);
    expect(fitsSoap('Contact', [row], 'Id', fields)).toBe(false);
    expect(fitsSoap('Contact', [{ Id: ID, Birthdate: '1990-01-31' }], 'Id', fields)).toBe(true);
  });

  it('leaves to REST a value named empty under what is no field of the object, where its fields are known', () => {
    const fields = soapFieldsOf({
      fields: ['Id', 'AccountId', 'Key__c'].map((name) => ({ name, type: 'string' })),
    });
    const relation = { Id: ID, Account: null };
    expect(fitsSoap('Contact', [relation])).toBe(true);
    expect(fitsSoap('Contact', [relation], 'Id', new Map())).toBe(true);
    expect(fitsSoap('Contact', [relation], 'Id', fields)).toBe(false);
    expect(fitsSoap('Contact', [{ Id: ID, accountid: null }], 'Id', fields)).toBe(true);
    // No Id to write is what an upsert by a key says of its record.
    expect(fitsSoap('Contact', [{ Id: null, Key__c: 'a' }], 'Key__c', fields)).toBe(true);
  });
});

describe('callsOf', () => {
  const rows = [ID, OTHER, ID].map((Id) => ({ Id, Description: '&&&&' }));

  it('cuts the rows where a call would pass its size, in their order, one at least in each', () => {
    const one = '<m:sObjects></m:sObjects>'.length + 130;
    expect(callsOf('Contact', rows)).toEqual([rows]);
    expect(callsOf('Contact', rows, undefined, 2 * one + 60)).toEqual([
      rows.slice(0, 2),
      [rows[2]],
    ]);
    expect(callsOf('Contact', rows, undefined, 1)).toEqual(rows.map((row) => [row]));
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

  it('reads an error of no field in particular, its tag empty', () => {
    const error = { statusCode: 'UNKNOWN_EXCEPTION', message: 'x' };
    const nil = { $: { 'xsi:nil': 'true' } };
    for (const fields of [nil, '', [nil], undefined]) {
      expect(
        savedOf({ result: { id: nil, success: 'false', errors: { ...error, fields } } }, 1),
      ).toEqual([{ id: null, success: false, errors: [{ ...error, fields: [] }] }]);
    }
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
    expect(updates.made.of('Contact').size).toBe(0);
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
    expect(updates.made.of('Contact').size).toBe(0);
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

  describe('refused whole by something of the moment', () => {
    beforeEach(() => vi.stubGlobal('setTimeout', shortWaits()));
    afterEach(() => vi.unstubAllGlobals());

    const rows = [{ Id: ID, LastName: 'Hazelgate' }];
    /** An org whose SOAP API refuses its first `times` calls with `code`, and what a run of it logs. */
    const refusing = (times: number, code: string) => {
      let calls = 0;
      const { conn, sent } = orgAnswering(() =>
        ++calls <= times ? fault(code, 'not a valid value: Hazelgate') : updated(saved(ID)),
      );
      const logged: string[] = [];
      const updates = new UpdatesWithoutPost(conn, { ...followed, log: (l) => logged.push(l) });
      const ways = (): string =>
        sent.map(({ url }) => (url.includes('/Soap/') ? 'soap' : 'rest')).join(' ');
      return { updates, ways, logged };
    };

    it('sends the same call again, with no post still', async () => {
      const { updates, ways, logged } = refusing(1, 'SERVER_UNAVAILABLE');
      expect(await updates.update('Contact', rows)).toMatchObject([{ success: true }]);
      expect(await updates.update('Contact', rows)).toMatchObject([{ success: true }]);
      expect(ways()).toBe('soap soap soap');
      expect(logged).toEqual([]);
    });

    it('sends through REST the batch refused each time alone, and the next one with no post again', async () => {
      const { updates, ways, logged } = refusing(5, 'SERVER_UNAVAILABLE');
      for (let batch = 0; batch < 3; batch++) await updates.update('Contact', rows);
      // The second one is tried once: the first waited for it to pass, in vain.
      expect(ways()).toBe('soap soap soap soap rest soap rest soap');
      expect(logged).toHaveLength(2);
      expect(logged[0]).toContain('1 record(s) of Contact');
      expect(logged[0]).toContain('SERVER_UNAVAILABLE');
      expect(logged.join()).not.toContain('Hazelgate');
    });

    it('takes a refusal that tells neither for one of the batch, and three in a row for one that lasts', async () => {
      const one = refusing(1, 'UNKNOWN_EXCEPTION');
      for (let batch = 0; batch < 2; batch++) await one.updates.update('Contact', rows);
      expect(one.ways()).toBe('soap rest soap');
      const each = refusing(9, 'UNKNOWN_EXCEPTION');
      for (let batch = 0; batch < 5; batch++) await each.updates.update('Contact', rows);
      expect(each.ways()).toBe('soap rest soap rest soap rest rest rest');
    });

    it('waits for nothing more once the run is stopped', async () => {
      const { updates, ways } = refusing(9, 'SERVER_UNAVAILABLE');
      let stopped = false;
      const real = globalThis.setTimeout;
      vi.stubGlobal('setTimeout', ((then: () => void, ms: number) => {
        stopped = true;
        return real(then, ms);
      }) as typeof setTimeout);
      await inItsOwnRun(async () => {
        stopsThisRun(() => stopped);
        await expect(updates.update('Contact', rows)).rejects.toMatchObject({
          errorCode: 'SERVER_UNAVAILABLE',
        });
      });
      expect(ways()).toBe('soap');
    });
  });

  it('gives the end of the day’s requests back as REST gives it, and sends no more', async () => {
    const rows = [{ Id: ID, LastName: 'x' }];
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

  it('sends through REST the rows XML does not carry alone, and says how many', async () => {
    const [third, fourth] = ['003000000000003AAA', '003000000000004AAA'];
    const { conn, sent } = orgAnswering(() => updated(saved(ID) + saved(third) + saved(fourth)));
    const logged: string[] = [];
    const updates = new UpdatesWithoutPost(conn, { ...followed, log: (l) => logged.push(l) });
    const rows = [
      { Id: ID, LastName: 'x' },
      { Id: OTHER, LastName: 'Hazel\u000Bgate' },
      { Id: third, LastName: 'y' },
      { Id: fourth, LastName: 'z' },
    ];
    expect(await updates.takes('Contact', rows)).toBe(true);
    expect(await updates.update('Contact', rows)).toMatchObject(
      rows.map(({ Id: id }) => ({ id, success: true })),
    );
    expect(sent.map(({ url }) => url.includes('/Soap/'))).toEqual([true, false]);
    expect(sent[0].body).not.toContain(OTHER);
    expect(JSON.parse(sent[1].body)).toMatchObject({ records: [{ id: OTHER }] });
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/1 record\(s\) of Contact .*character XML does not carry/);
    expect(logged[0]).not.toMatch(/Hazel/);
    expect([...updates.made.of('Contact')]).toEqual([
      [OTHER, { saves: 1, fields: new Set(['LastName']), why: new Set(['character']) }],
    ]);
  });

  it('refuses the rows of a second call that failed, and keeps what the first one wrote', async () => {
    const { conn, sent } = orgAnswering(() => updated(saved(ID)), {
      fails: { errorCode: 'REQUEST_LIMIT_EXCEEDED', message: 'TotalRequests exceeded' },
    });
    const updates = new UpdatesWithoutPost(conn, followed);
    const rows = [
      { Id: OTHER, LastName: 'a\u000Bb' },
      { Id: ID, LastName: 'x' },
    ];
    expect(await updates.update('Contact', rows)).toMatchObject([
      {
        id: OTHER,
        success: false,
        errors: [{ statusCode: 'REQUEST_LIMIT_EXCEEDED', message: expect.any(String) }],
      },
      { id: ID, success: true },
    ]);
    expect(sent).toHaveLength(2);
    // One that may have written says so of the whole batch: what it did is looked for.
    const lost = orgAnswering(() => updated(saved(ID)), { fails: { code: 'ETIMEDOUT' } });
    await expect(
      new UpdatesWithoutPost(lost.conn, followed).update('Contact', rows),
    ).rejects.toMatchObject({ code: 'ETIMEDOUT' });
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
    // The one REST took after all makes the post the first call asked Salesforce not to.
    expect([...updates.made.of('Contact').keys()]).toEqual([OTHER]);
    expect(updates.made.of('Contact').get(OTHER)?.why).toEqual(new Set(['duplicate']));
  });

  it('does not call refused a row sent again whose answer was lost: it may be written', async () => {
    const ruled =
      '<result><errors><message>Use one of these records?</message>' +
      '<statusCode>DUPLICATES_DETECTED</statusCode></errors><id xsi:nil="true"/>' +
      '<success>false</success></result>';
    const upserted = (fails: OrgSays['fails']): Promise<unknown> => {
      const { conn } = orgAnswering(() => updated(ruled), { fails });
      return new UpdatesWithoutPost(conn, followed).upsert('Contact', 'Key__c', [
        { Key__c: 'K', LastName: 'x' },
      ]);
    };
    const lost = await upserted({ code: 'ECONNRESET', message: 'read ECONNRESET' }).catch(
      (err: unknown) => err,
    );
    expect(whatTheWriteLeft(lost)).toBe('may-have-written');
    // One the org refused whole wrote nothing: the first answer stands.
    expect(await upserted({ errorCode: 'INVALID_FIELD', message: 'No such column' })).toMatchObject(
      [{ success: false, errors: [{ statusCode: 'DUPLICATES_DETECTED' }] }],
    );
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

describe('an update held to a date', () => {
  const condition = { unmodifiedSince: Date.parse('2026-11-05T08:59:59.000Z') };
  const heldTo = 'Thu, 05 Nov 2026 08:59:59 GMT';
  const rowsOf = (body: string): unknown[] =>
    (JSON.parse(body) as { records: object[] }).records.map((row) => {
      const values: Record<string, unknown> = { ...row };
      delete values.attributes;
      return values;
    });

  it('goes through REST whole, which alone takes the date', async () => {
    const { conn, sent } = orgAnswering(() => updated(saved(ID)));
    const updates = new UpdatesWithoutPost(conn, followed);
    await updates.update('Contact', [{ Id: ID, LastName: 'x' }], { condition });
    expect(sent.map(({ url }) => url.includes('/Soap/'))).toEqual([false]);
    expect(sent[0].headers).toMatchObject({ 'If-Unmodified-Since': heldTo });
  });

  it('sends the fields the date is for so, then the others with no post, of the records it was not refused for', async () => {
    const third = '003000000000003AAA';
    const { conn, sent } = orgAnswering(() => updated(saved(ID) + saved(third)), {
      refuses: [OTHER],
    });
    const logged: string[] = [];
    const updates = new UpdatesWithoutPost(conn, { ...followed, log: (l) => logged.push(l) });
    const answers = await updates.update(
      'Contact',
      [
        { Id: ID, Description: 'a', LastName: 'x' },
        { Id: OTHER, Description: 'b', LastName: 'y' },
        // No text of it to hold to a date, and a text alone.
        { Id: third, LastName: 'z' },
        { Id: '003000000000004AAA', Description: 'd' },
      ],
      { condition, fields: new Set(['Description']) },
    );
    expect(answers).toMatchObject([
      { id: ID, success: true },
      { id: OTHER, success: false, errors: [CHANGED_SINCE_REFUSAL] },
      { id: third, success: true },
      { id: '003000000000004AAA', success: true },
    ]);
    const [texts, others] = sent;
    expect(sent).toHaveLength(2);
    expect(texts.headers).toMatchObject({ 'If-Unmodified-Since': heldTo });
    expect(rowsOf(texts.body)).toEqual([
      { id: ID, Description: 'a' },
      { id: OTHER, Description: 'b' },
      { id: '003000000000004AAA', Description: 'd' },
    ]);
    expect(others.url).toContain('/Soap/');
    expect(others.body).toContain('<s:LastName>x</s:LastName>');
    expect(others.body).toContain('<s:LastName>z</s:LastName>');
    expect(others.body).not.toMatch(/<s:LastName>y|Description/);
    expect(logged).toEqual([
      expect.stringMatching(/2 record\(s\) of Contact .*only if nobody changed them since/),
    ]);
    // Of the two the org took, the text alone went with a post.
    const one = { saves: 1, fields: new Set(['Description']), why: new Set(['held']) };
    expect([...updates.made.of('Contact')]).toEqual([
      [ID, one],
      ['003000000000004AAA', one],
    ]);
  });

  describe('whose text holds a character XML does not carry', () => {
    const MASKED = 'Cased hoarding \u000B by the gate';
    /** An org that follows contacts, and what became of `texts`, each of a contact whose name changes with it. */
    const sending = async (texts: string[]) => {
      const rows = texts.map((Description, n) => ({
        ...{ Id: `00300000000000${n + 1}AAA`, LastName: 'Masked', Description },
      }));
      const org = await restAndSoapOrg({
        objectApiName: 'Contact',
        fields: [
          { name: 'LastName', nillable: false },
          { name: 'Description', type: 'textarea' },
        ],
        records: rows.map(({ Id }) => ({ Id, LastName: 'Real', Description: 'Real' })),
      });
      const logged: string[] = [];
      const updates = new UpdatesWithoutPost(org.conn, {
        ...{ ...followed, log: (line) => logged.push(line) },
        fieldsOf: async (name) => soapFieldsOf(await org.describe(name)),
      });
      const fields = new Set(['Description']);
      const answers = await updates.update('Contact', rows, { condition, fields });
      expect(answers).toMatchObject(rows.map(({ Id: id }) => ({ id, success: true })));
      expect([...org.held.values()]).toEqual(rows);
      const made = [...updates.made.of('Contact').values()];
      return { calls: org.calls, posts: org.posts.length, logged, made };
    };
    const textAlone = { saves: 1, fields: new Set(['Description']), why: new Set(['held']) };

    it.each([
      ['one record', [MASKED], 1],
      ['every record of the call', [MASKED, MASKED], 2],
      ['one of its records', [MASKED, 'Plain'], 2],
    ])(
      'sends the name of %s with no post, its text alone through REST',
      async (_, texts, count) => {
        const { calls, posts, made, logged } = await sending(texts);
        expect(calls).toEqual([`rest update ${count}`, `soap update ${count}`]);
        // The one post of each says its text, and is counted under it, never under the name.
        expect(posts).toBe(count);
        expect(made).toEqual(texts.map(() => textAlone));
        expect(logged).toEqual([
          expect.stringMatching(new RegExp(`${count} record\\(s\\) of Contact .*only if nobody`)),
        ]);
        expect(logged.join()).not.toMatch(/hoarding|Masked|Real/);
      },
    );
  });

  describe('whose other fields did not follow', () => {
    const rows = [
      { Id: ID, Description: 'a', LastName: 'x' },
      { Id: OTHER, Description: 'b', LastName: 'y' },
    ];
    /** The records whose text alone the update says it wrote, and what it answered or threw. */
    const sending = async (soap: () => ReturnType<typeof xml>) => {
      const { conn } = orgAnswering(soap, { refuses: [OTHER] });
      const written: string[] = [];
      const answer = await new UpdatesWithoutPost(conn, followed)
        .update('Contact', rows, {
          condition,
          fields: new Set(['Description']),
          written: (ids) => written.push(...ids),
        })
        .catch((err: unknown) => ({ err }));
      return { written, answer };
    };

    it('says which records hold the first alone, before the others are sent', async () => {
      const { written, answer } = await sending(() =>
        updated(
          '<result><errors><message>No digits</message><statusCode>' +
            'FIELD_CUSTOM_VALIDATION_EXCEPTION</statusCode></errors><id xsi:nil="true"/>' +
            '<success>false</success></result>',
        ),
      );
      expect(answer).toMatchObject([
        { success: false, errors: [{ message: 'No digits' }] },
        { success: false, errors: [CHANGED_SINCE_REFUSAL] },
      ]);
      expect(written).toEqual([ID]);
    });

    it('refuses the records of a call that failed whole, and throws one that may have written', async () => {
      const spent = await sending(() => fault('REQUEST_LIMIT_EXCEEDED', 'TotalRequests exceeded'));
      expect(spent.answer).toMatchObject([
        { success: false, errors: [{ statusCode: 'REQUEST_LIMIT_EXCEEDED' }] },
        { success: false, errors: [CHANGED_SINCE_REFUSAL] },
      ]);
      expect(spent.written).toEqual([ID]);
      const lost = await sending(() => xml(200, '<unread/>'));
      expect(lost.answer).toMatchObject({ err: { code: ANSWER_NOT_READ } });
      expect(lost.written).toEqual([ID]);
    });
  });

  it('is one call of an object the org does not follow', async () => {
    const { conn, sent } = orgAnswering(() => updated(saved(ID)));
    const updates = new UpdatesWithoutPost(conn, { ...followed, follows: async () => false });
    await updates.update('Lead', [{ Id: ID, Description: 'a', LastName: 'x' }], {
      condition,
      fields: new Set(['Description']),
    });
    expect(sent.map(({ body }) => rowsOf(body))).toEqual([
      [{ id: ID, Description: 'a', LastName: 'x' }],
    ]);
  });
});

describe('an update with no post the network breaks', () => {
  const cut = (): never => {
    throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  };
  const rows = [
    { Id: ID, LastName: 'x' },
    { Id: OTHER, LastName: 'y' },
  ];
  const at = new Date(Date.now() + 60_000).toISOString();

  beforeEach(() => vi.stubGlobal('setTimeout', shortWaits()));
  afterEach(() => vi.unstubAllGlobals());

  it('goes again, with no post still, as one through REST does', async () => {
    let calls = 0;
    const { conn, sent } = orgAnswering(() =>
      ++calls < 3 ? cut() : updated(saved(ID) + saved(OTHER)),
    );
    const updates = new UpdatesWithoutPost(conn, followed);
    expect(await updates.update('Contact', rows)).toMatchObject([
      { id: ID, success: true },
      { id: OTHER, success: true },
    ]);
    expect(calls).toBe(3);
    expect(sent.some(({ url }) => url.includes('/composite/sobjects'))).toBe(false);
  });

  it('writes no second time what the org took, and leaves what someone changed meanwhile', async () => {
    let calls = 0;
    const third = '003000000000003AAA';
    const { conn, sent } = orgAnswering(() => (++calls < 2 ? cut() : updated(saved(third))), {
      reads: (soql) =>
        soql.includes('LastModifiedDate')
          ? [ID, OTHER].map((Id) => ({ Id, LastModifiedDate: at, LastModifiedById: '005X' }))
          : [
              { Id: ID, LastName: 'x' },
              { Id: OTHER, LastName: 'By hand' },
            ],
    });
    const updates = new UpdatesWithoutPost(conn, followed);
    const answers = await updates.update('Contact', [...rows, { Id: third, LastName: 'z' }]);
    expect(answers).toMatchObject([
      { id: ID, success: true },
      { id: OTHER, success: false, errors: [{ statusCode: 'MAY_BE_WRITTEN_THEN_CHANGED' }] },
      { id: third, success: true },
    ]);
    const last = sent.at(-1)!;
    expect(last.body).toContain('<s:LastName>z</s:LastName>');
    expect(last.body).not.toMatch(/<s:LastName>[xy]</);
  });

  it('says a record someone changed is left as it is when the org never had the first send', async () => {
    let calls = 0;
    const { conn } = orgAnswering(() => (++calls < 2 ? cut() : updated(saved(ID))), {
      reads: (soql) =>
        soql.includes('LastModifiedDate')
          ? [{ Id: OTHER, LastModifiedDate: at, LastModifiedById: '005X' }]
          : [{ Id: OTHER, LastName: 'By hand' }],
    });
    const updates = new UpdatesWithoutPost(conn, followed);
    expect(await updates.update('Contact', rows)).toMatchObject([
      { id: ID, success: true },
      { id: OTHER, success: false, errors: [{ statusCode: 'CHANGED_SINCE_SENT' }] },
    ]);
  });

  it('gives up after the sends REST has, and once for the next calls until one is answered', async () => {
    let calls = 0;
    const { conn } = orgAnswering(() => (calls++, cut()));
    const updates = new UpdatesWithoutPost(conn, followed);
    const thrown = await updates.update('Contact', rows).catch((err: unknown) => err);
    expect(whatTheWriteLeft(thrown)).toBe('may-have-written');
    expect(calls).toBe(4);
    await expect(updates.update('Contact', rows)).rejects.toThrow('socket hang up');
    expect(calls).toBe(5);
  });

  it('sends an upsert once: its second answer would say updated of a record the first one created', async () => {
    let calls = 0;
    const { conn } = orgAnswering(() => (calls++, cut()));
    const updates = new UpdatesWithoutPost(conn, followed);
    await expect(updates.upsert('Contact', 'Key__c', [{ Key__c: '1' }])).rejects.toThrow('socket');
    expect(calls).toBe(1);
  });
});

describe('a call that goes on with one more send', () => {
  beforeEach(() => vi.stubGlobal('setTimeout', shortWaits()));
  afterEach(() => vi.unstubAllGlobals());

  const row = { Id: ID, LastName: 'Hazelgate' };
  /** A value XML does not carry: its record goes through REST. */
  const uncarried = { Id: OTHER, LastName: 'Hazel\u0001gate' };
  const ruled =
    '<result><errors xsi:type="Error"><message>duplicates</message>' +
    '<statusCode>DUPLICATES_DETECTED</statusCode></errors><id xsi:nil="true"/>' +
    '<success>false</success></result>';
  const once = (first: ReturnType<typeof xml>, then = updated(saved(ID))) => {
    let calls = 0;
    return () => (++calls === 1 ? first : then);
  };
  const held = { condition: { unmodifiedSince: 0 }, fields: new Set(['Description']) };

  it.each([
    ['refused for a reason of the moment', once(fault('SERVER_UNAVAILABLE', 'busy')), [row]],
    ['refused whole, then through REST', once(fault('API_DISABLED_FOR_ORG', 'off')), [row]],
    ['refused by a duplicate rule', once(updated(ruled)), [row]],
    ['with a row XML does not carry', once(updated(saved(ID))), [row, uncarried]],
    ['with fields held to a date', once(updated(saved(ID))), [{ ...row, Description: 'a' }], held],
  ])('is said to go again before that send: %s', async (_, soap, rows, hold?: typeof held) => {
    const { conn, sent } = orgAnswering(soap);
    const updates = new UpdatesWithoutPost(conn, followed);
    const told: string[] = [];
    await tellingSendsAgain(
      (answerLost) => void told.push(`answer lost: ${answerLost}, after ${sent.length}`),
      () => updates.update('Contact', rows, hold),
    );
    expect(sent).toHaveLength(2);
    expect(told).toEqual(['answer lost: false, after 1']);
  });

  it('says so of an upsert too, whether its first send created records or none', async () => {
    const upserted = (inside: string) => xml(200, `<upsertResponse>${inside}</upsertResponse>`);
    const created = `<result><created>true</created><id>${ID}</id><success>true</success></result>`;
    const keyed = { Key__c: 'a', LastName: 'Hazelgate' };
    const two = [keyed, { Key__c: 'b', LastName: 'Hazel\u0001gate' }];
    const busy = once(fault('SERVER_UNAVAILABLE', 'busy'), upserted(created));
    for (const [soap, rows] of [
      [busy, [keyed]],
      [() => upserted(created), two],
      [() => upserted(created + ruled), [keyed, { ...keyed, Key__c: 'b' }]],
    ] as const) {
      const { conn, sent } = orgAnswering(soap);
      const told: string[] = [];
      await tellingSendsAgain(
        (answerLost) => void told.push(`answer lost: ${answerLost}, after ${sent.length}`),
        () => new UpdatesWithoutPost(conn, followed).upsert('Contact', 'Key__c', rows),
      );
      expect(sent).toHaveLength(2);
      expect(told).toEqual(['answer lost: false, after 1']);
    }
  });

  it('says nothing of one that is answered at once', async () => {
    const { conn } = orgAnswering(() => updated(saved(ID)));
    const again = vi.fn();
    await tellingSendsAgain(again, () =>
      new UpdatesWithoutPost(conn, followed).update('Contact', [row]),
    );
    expect(again).not.toHaveBeenCalled();
  });

  describe('that cannot be written down', () => {
    const full = () => Promise.reject(new RunFileLineError('no space left'));
    const updating = (soap: () => ReturnType<typeof xml>, rows: object[], hold?: typeof held) => {
      const { conn, sent } = orgAnswering(soap);
      const updates = new UpdatesWithoutPost(conn, followed);
      return {
        sent,
        answer: tellingSendsAgain(full, () => updates.update('Contact', rows as never, hold)),
      };
    };

    it('does not go, and the call ends as the send before it did', async () => {
      const busy = updating(once(fault('SERVER_UNAVAILABLE', 'busy')), [row]);
      await expect(busy.answer).rejects.toMatchObject({ errorCode: 'SERVER_UNAVAILABLE' });
      expect(busy.sent).toHaveLength(1);
      const duplicate = updating(once(updated(ruled)), [row]);
      expect(await duplicate.answer).toMatchObject([
        { success: false, errors: [{ statusCode: 'DUPLICATES_DETECTED' }] },
      ]);
      expect(duplicate.sent).toHaveLength(1);
    });

    it('keeps what the send before it wrote, and refuses the rows it was to send', async () => {
      const notSent = { statusCode: 'NOT_SENT', message: expect.stringContaining('no space left') };
      const two = updating(once(updated(saved(ID))), [row, uncarried]);
      expect(await two.answer).toMatchObject([
        { id: ID, success: true },
        { id: OTHER, success: false, errors: [notSent] },
      ]);
      expect(two.sent).toHaveLength(1);
      const dated = updating(once(updated(saved(ID))), [{ ...row, Description: 'a' }], held);
      expect(await dated.answer).toMatchObject([{ id: ID, success: false, errors: [notSent] }]);
      expect(dated.sent).toHaveLength(1);
    });
  });
});
