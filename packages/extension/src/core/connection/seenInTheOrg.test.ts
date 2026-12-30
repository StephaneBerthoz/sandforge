import { describe, expect, it } from 'vitest';
import {
  datedFrom,
  fromTheEdge,
  inList,
  readRows,
  since,
  userOf,
  type Answer,
  type Carry,
  type Request,
} from './seenInTheOrg.js';

const API = 'https://org.example.com/services/data/v66.0/';
const UPDATE: Request = {
  method: 'PATCH',
  url: `${API}composite/sobjects`,
  headers: { Authorization: 'Bearer token' },
  body: '{}',
};

const answered = (statusCode: number, body: unknown, date?: string): Answer => ({
  statusCode,
  headers: date === undefined ? {} : { date },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

/** What carries each call to `answer`, and the calls it had. */
function carrying(answer: Answer): { carry: Carry; asked: Request[] } {
  const asked: Request[] = [];
  return { carry: async (request) => (asked.push(request), answer), asked };
}

describe('what the org holds, read as a call goes again', () => {
  it('reads its rows under the name the call goes by, and how far apart the two clocks are', async () => {
    const ahead = 3_600_000;
    const { carry, asked } = carrying(
      answered(200, { records: [{ Id: 'a' }] }, new Date(Date.now() + ahead).toUTCString()),
    );
    const read = await readRows({ carry, request: UPDATE, api: API }, 'SELECT Id FROM Account');
    expect(read?.rows).toEqual([{ Id: 'a' }]);
    expect(asked).toEqual([
      {
        method: 'GET',
        url: `${API}query?q=SELECT%20Id%20FROM%20Account`,
        headers: { Authorization: 'Bearer token' },
      },
    ]);
    // The date of an answer is to the second: the span holds what it leaves in doubt.
    expect(read?.ahead.least).toBeLessThanOrEqual(ahead);
    expect(read?.ahead.most).toBeGreaterThanOrEqual(ahead);
    expect(Number(read?.ahead.most) - Number(read?.ahead.least)).toBeLessThan(2_000);
  });

  it('dates what a call did from the second it was sent, on the clock of the org', () => {
    expect(datedFrom(10_400, { least: 0, most: 0 })).toBe(10_000);
    expect(datedFrom(10_400, { least: -500, most: 600 })).toBe(9_000);
    expect(datedFrom(10_400, { least: 3_600_000, most: 3_601_000 })).toBe(3_610_000);
  });

  it('fails as a call not sent when no answer comes, or a page in its place', async () => {
    const lost: Carry = () => Promise.reject(new Error('socket hang up'));
    const edge = carrying(answered(503, '<html>Service Unavailable</html>')).carry;
    const page = carrying(answered(200, '<html>Sign in</html>')).carry;
    for (const carry of [lost, edge, page]) {
      await expect(
        readRows({ carry, request: UPDATE, api: API }, 'SELECT Id FROM Account'),
      ).rejects.toMatchObject({
        code: 'ECONNREFUSED',
      });
    }
  });

  it('reads nothing of what the org holds no such column or object of, and fails on any other refusal', async () => {
    const refusing = (status: number, errorCode: string) =>
      readRows(
        {
          carry: carrying(answered(status, [{ errorCode, message: 'Refused.' }])).carry,
          request: UPDATE,
          api: API,
        },
        'SELECT Id FROM Account',
      );
    expect(await refusing(400, 'INVALID_FIELD')).toBeUndefined();
    expect(await refusing(400, 'INVALID_TYPE')).toBeUndefined();
    expect(await refusing(400, 'INVALID_TYPE_FOR_OPERATION')).toBeUndefined();
    await expect(refusing(503, 'SERVER_UNAVAILABLE')).rejects.toMatchObject({
      message: 'SERVER_UNAVAILABLE: Refused.',
      code: 'ECONNREFUSED',
    });
    await expect(refusing(401, 'INVALID_SESSION_ID')).rejects.toMatchObject({
      code: 'ECONNREFUSED',
    });
  });

  it('tells an answer of the edge from an error of the API', () => {
    expect(fromTheEdge(answered(503, '<html></html>'))).toBe(true);
    expect(fromTheEdge(answered(503, [{ errorCode: 'SERVER_UNAVAILABLE' }]))).toBe(false);
    expect(fromTheEdge(answered(500, '<faultcode>sf:UNKNOWN</faultcode>'))).toBe(false);
    expect(fromTheEdge(answered(404, ''))).toBe(false);
  });

  it('names the user the calls are made as, where the org says it', async () => {
    const identity = 'https://login.salesforce.com/id/00D000000000001AAA/005000000000001AAA';
    const asking = (body: unknown) =>
      userOf({ carry: carrying(answered(200, body)).carry, request: UPDATE, api: API });
    expect(await asking({ identity })).toBe('005000000000001');
    expect(await asking({})).toBeUndefined();
  });

  it('tells the records deleted since the call was sent, and those back, by the date the org gives them', async () => {
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const rows = [
      { Id: '001000000000001AAA', IsDeleted: true, SystemModstamp: at(0) },
      { Id: '001000000000002AAA', IsDeleted: true, SystemModstamp: at(-60_000) },
      { Id: '001000000000003AAA', IsDeleted: false, SystemModstamp: at(0) },
    ];
    const asked: string[] = [];
    const carry: Carry = async ({ url }) => {
      asked.push(decodeURIComponent(url.slice(API.length)));
      const sobjects = [
        { name: 'Account', keyPrefix: '001', queryable: true },
        { name: 'NotRead', keyPrefix: '00x', queryable: false },
      ];
      return answered(200, url.endsWith('sobjects') ? { sobjects } : { records: rows });
    };
    const ids = [...rows.map(({ Id }) => Id), '00x000000000001AAA'];
    const org = { carry, request: UPDATE, api: API };
    expect(await since('deleted', org, ids, Date.now())).toEqual(new Set(['001000000000001']));
    expect(await since('back', org, ids, Date.now())).toEqual(new Set(['001000000000003']));
    // One of the very second may have come before the call.
    expect(await since('deleted', org, ids, Date.now() + 1, true)).toEqual(new Set());
    // The objects of an org are read once a connection.
    expect(asked.filter((url) => url === 'sobjects')).toHaveLength(1);
    expect(asked.at(-1)).toMatch(
      /^queryAll\?q=SELECT Id, IsDeleted, SystemModstamp FROM Account WHERE Id IN \('0010/,
    );
  });

  it('lists each id once', () => {
    expect(inList(['a', 'b', 'a'])).toBe("'a','b'");
  });
});
