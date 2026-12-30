import { describe, expect, it } from 'vitest';

import { asOneOrg, SlicedOrg, type SlicedRow } from './slicedOrg.js';

/** The `n`-th contact, created long before any run. */
function contact(n: number): SlicedRow {
  return {
    Id: `003${String(n).padStart(12, '0')}AAA`,
    LastName: n % 2 === 0 ? `Even${n}` : `Odd${n}`,
    Email: `person${n}@example.com`,
    CreatedDate: '2020-01-01T00:00:00.000Z',
  };
}

type Answer = {
  records: Array<Record<string, unknown>>;
  done: boolean;
  totalSize: number;
  nextRecordsUrl?: string;
};

function connectionOf(org: SlicedOrg) {
  return org.connection as unknown as {
    query: (soql: string, options?: { headers?: Record<string, string> }) => Promise<Answer>;
    queryMore: (url: string) => Promise<Answer>;
    sobject: (name: string) => {
      update: (batch: Array<Record<string, unknown>>) => Promise<Array<Record<string, unknown>>>;
    };
    soap: { getServerTimestamp: () => Promise<{ timestamp: string }> };
    request: (r: string | { url: string }) => Promise<unknown>;
    limitInfo?: unknown;
  };
}

describe('SlicedOrg', () => {
  it('reads past an Id, by Id, under a LIMIT, saying what the statement selects, a page at a time', async () => {
    const org = new SlicedOrg([5, 1, 4, 2, 3].map(contact));
    const conn = connectionOf(org);

    const first = await conn.query(
      `SELECT Id, Email FROM Contact WHERE Id > '${contact(1).Id}' ORDER BY Id LIMIT 3`,
      { headers: { 'Sforce-Query-Options': 'batchSize=2' } },
    );
    expect(first.totalSize).toBe(3);
    expect(first.done).toBe(false);
    expect(first.records.map((r) => r.Id)).toEqual([contact(2).Id, contact(3).Id]);
    const next = await conn.queryMore(String(first.nextRecordsUrl));
    expect(next.records.map((r) => r.Id)).toEqual([contact(4).Id]);
    expect(next.done).toBe(true);
    expect(Object.keys(next.records[0]).sort()).toEqual(['Email', 'Id', 'attributes']);
  });

  it('reads article versions by their ids or one status, and refuses any other statement on them', async () => {
    const version = (n: number, PublishStatus: string) => ({ Id: `ka0${n}`, PublishStatus });
    const org = new SlicedOrg([version(1, 'Online'), version(2, 'Draft')], {
      objectApiName: 'Knowledge__kav',
    });
    const conn = connectionOf(org);

    for (const refused of [
      'SELECT COUNT() FROM Knowledge__kav',
      "SELECT Id FROM Knowledge__kav WHERE Id > 'ka00' ORDER BY Id LIMIT 5",
    ]) {
      await expect(conn.query(refused)).rejects.toMatchObject({ errorCode: 'MALFORMED_QUERY' });
    }
    const online = "SELECT Id FROM Knowledge__kav WHERE PublishStatus = 'Online'";
    expect((await conn.query(online)).records.map((r) => r.Id)).toEqual(['ka01']);
    const byId = "SELECT Id FROM Knowledge__kav WHERE Id IN ('ka02')";
    expect((await conn.query(byId)).records.map((r) => r.Id)).toEqual(['ka02']);
  });

  it('keeps the rows of a filter, a range, a list of ids and a creation date', async () => {
    let now = Date.parse('2026-11-14T10:00:00.000Z');
    const org = new SlicedOrg([1, 2, 3, 4].map(contact), { now: () => now });
    const conn = connectionOf(org);
    now += 5_000;
    org.insert({ ...contact(5), CreatedDate: undefined } as unknown as SlicedRow);

    const counted = async (where: string) =>
      (await conn.query(`SELECT COUNT() FROM Contact WHERE ${where}`)).totalSize;
    expect(await counted("(LastName LIKE 'Even%')")).toBe(2);
    expect(await counted(`Id > '${contact(1).Id}' AND Id <= '${contact(3).Id}'`)).toBe(2);
    expect(await counted(`Id IN ('${contact(2).Id}', '${contact(9).Id}')`)).toBe(1);
    expect(await counted('CreatedDate >= 2026-11-14T10:00:00Z')).toBe(1);
  });

  it('refuses a column its describe does not list, and a read too large for it, as the org does', async () => {
    const org = new SlicedOrg([1, 2, 3].map(contact), { timeoutAbove: 2 });
    const conn = connectionOf(org);

    await expect(conn.query('SELECT Id, Phone FROM Contact')).rejects.toMatchObject({
      errorCode: 'INVALID_FIELD',
    });
    await expect(conn.query('SELECT Id FROM Contact ORDER BY Id LIMIT 3')).rejects.toMatchObject({
      errorCode: 'QUERY_TIMEOUT',
    });
    await expect(conn.query('SELECT Id FROM Contact ORDER BY Id LIMIT 2')).resolves.toMatchObject({
      totalSize: 2,
    });
  });

  it('writes an update, refuses one of a row deleted since, and keeps every call in order', async () => {
    const org = new SlicedOrg([1, 2].map(contact));
    const conn = connectionOf(org);
    org.delete(contact(2).Id);

    const results = await conn.sobject('Contact').update([
      { Id: contact(1).Id, Email: 'masked@example.com' },
      { Id: contact(2).Id, Email: 'masked@example.com' },
    ]);

    expect(results[0]).toEqual({ success: true, id: contact(1).Id });
    expect(results[1]).toMatchObject({
      success: false,
      errors: [{ statusCode: 'ENTITY_IS_DELETED' }],
    });
    expect(org.row(contact(1).Id)?.Email).toBe('masked@example.com');
    expect(org.journal).toEqual([{ kind: 'update', ids: [contact(1).Id, contact(2).Id] }]);
  });

  it('refuses a value its describe says the field does not take, as the org words it', async () => {
    const org = new SlicedOrg([1, 2, 3].map(contact), {
      facts: {
        LastName: { length: 8, nillable: false },
        Email: { unique: true, externalId: true },
      },
    });
    const conn = connectionOf(org);

    const answers = await conn.sobject('Contact').update([
      { Id: contact(1).Id, Email: 'same@example.com' },
      { Id: contact(2).Id, Email: 'SAME@example.com' },
      { Id: contact(3).Id, LastName: 'far too long' },
      { Id: contact(3).Id, LastName: null },
      { Id: contact(3).Id, Email: null },
    ]);

    expect(answers.map(({ success }) => success)).toEqual([true, false, false, false, true]);
    expect(answers.map(({ errors }) => (errors as unknown[] | undefined)?.[0])).toEqual([
      undefined,
      {
        statusCode: 'DUPLICATE_VALUE',
        message: `duplicate value found: Email duplicates value on record with id: ${contact(1).Id.slice(0, 15)}`,
        fields: [],
      },
      {
        statusCode: 'STRING_TOO_LONG',
        message: 'LastName: data value too large: far too long (max length=8)',
        fields: ['LastName'],
      },
      {
        statusCode: 'REQUIRED_FIELD_MISSING',
        message: 'Required fields are missing: [LastName]',
        fields: ['LastName'],
      },
      undefined,
    ]);
  });

  it('lets no one change an email sent or received, nor the relation of one, as Salesforce does', async () => {
    const email = (n: number, Status: string) => ({
      Id: `02s${String(n).padStart(12, '0')}AAA`,
      Subject: `Letter ${n}`,
      Status,
    });
    const org = new SlicedOrg([email(1, '3'), email(2, '5')], { objectApiName: 'EmailMessage' });
    const conn = connectionOf(org);
    const relation = { Id: '0B6000000000001AAA', RelationType: 'ToAddress' };
    const relations = new SlicedOrg([relation], { objectApiName: 'EmailMessageRelation' });
    const refused = { statusCode: 'INVALID_OPERATION', message: 'operation is not allowed' };

    expect(
      await conn
        .sobject('EmailMessage')
        .update([1, 2].map((n) => ({ Id: email(n, '').Id, Subject: 'Masked' }))),
    ).toMatchObject([{ success: false, errors: [refused] }, { success: true }]);
    expect(
      await connectionOf(relations).sobject('EmailMessageRelation').update([relation]),
    ).toMatchObject([{ success: false, errors: [refused] }]);
    const count = async (where: string): Promise<unknown> =>
      (
        (await conn.query(`SELECT COUNT() FROM EmailMessage WHERE ${where}`)) as {
          totalSize: number;
        }
      ).totalSize;
    expect(await count("Status = '5'")).toBe(1);
    expect(await count("(Subject LIKE 'Letter%') AND Status != '5'")).toBe(1);
    expect(await count('Id = null')).toBe(0);
  });

  it('says its clock, its limits, its own figure of the rows, and its usage as jsforce keeps it', async () => {
    const org = new SlicedOrg([1, 2, 3].map(contact), {
      now: () => Date.parse('2026-11-14T10:00:00.000Z'),
      limits: { Max: 15_000, Remaining: 14_000 },
    });
    const conn = connectionOf(org);
    org.limitInfo = { apiUsage: { used: 1000, limit: 15_000 } };

    expect(await conn.soap.getServerTimestamp()).toEqual({ timestamp: '2026-11-14T10:00:00.000Z' });
    expect(await conn.request({ url: '/limits' })).toEqual({
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
    });
    expect(await conn.request('/services/data/v62.0/limits/recordCount?sObjects=Contact')).toEqual({
      sObjects: [{ name: 'Contact', count: 3 }],
    });
    expect(conn.limitInfo).toEqual({ apiUsage: { used: 1000, limit: 15_000 } });
  });
});

describe('what reaches a SlicedOrg', () => {
  it('is each call its connection sends, REST through its request and SOAP through its transport, replaced or not', async () => {
    const org = new SlicedOrg([1, 2].map(contact));
    const conn = connectionOf(org);
    const through: string[] = [];
    const send = conn.request;
    conn.request = (call) => {
      through.push(typeof call === 'string' ? call : call.url);
      return send(call);
    };

    await conn.query('SELECT Id FROM Contact ORDER BY Id LIMIT 5');
    await conn.sobject('Contact').update([{ Id: contact(1).Id, LastName: 'Masked' }]);
    await conn.soap.getServerTimestamp();

    expect(org.received.map((url) => url.replace(/^.*\/v?62\.0/, ''))).toEqual([
      '/query',
      '/composite/sobjects',
      '',
    ]);
    // Whoever replaces its request sees its REST calls: a count of them misses none.
    expect(through).toEqual(org.received.slice(0, 2));
  });

  it('is kept by the first of orgs taken as one, each statement answered by the org of its object', async () => {
    const contacts = new SlicedOrg([1, 2].map(contact));
    const lead = { ...contact(1), Id: '00Q000000000001AAA' };
    const leads = new SlicedOrg([lead], { objectApiName: 'Lead' });
    const one = asOneOrg([contacts, leads]) as unknown as ReturnType<typeof connectionOf>;

    const read = await one.query('SELECT Id FROM Lead ORDER BY Id LIMIT 5');
    await one.sobject('Contact').update([{ Id: contact(2).Id, LastName: 'Masked' }]);

    expect(read.records.map(({ Id }) => Id)).toEqual([lead.Id]);
    expect(contacts.row(contact(2).Id)).toMatchObject({ LastName: 'Masked' });
    expect(contacts.received).toHaveLength(2);
    expect(leads.received).toEqual([]);
  });
});
