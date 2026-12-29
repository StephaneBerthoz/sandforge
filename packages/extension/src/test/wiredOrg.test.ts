import jsforce from 'jsforce';
import type { Connection } from 'jsforce';
import { Transport } from 'jsforce/lib/transport';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SlicedOrg } from './slicedOrg.js';
import { answerTogether, fakeSf, WIRED_INSTANCE, WiredOrg } from './wiredOrg.js';

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;
const contacts = (count: number): SlicedOrg =>
  new SlicedOrg(
    Array.from({ length: count }, (_, i) => ({
      Id: idOf(i + 1),
      LastName: `Last${i + 1}`,
      CreatedDate: '2020-01-01T00:00:00.000Z',
    })),
  );

const connected = (instanceUrl = WIRED_INSTANCE): Connection =>
  new jsforce.Connection({ instanceUrl, accessToken: 'live-session-token', version: '66.0' });

describe('WiredOrg', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('answers the reads and the writes of any connection from its rows, and keeps each as it came', async () => {
    const held = contacts(3);
    const org = new WiredOrg([held]);
    org.answerAll(Transport);
    const conn = connected();

    const read = await conn.query('SELECT Id FROM Contact ORDER BY Id LIMIT 5');
    await conn.sobject('Contact').update([{ Id: idOf(2), LastName: 'Masked' }]);

    expect(read.records.map(({ Id }) => Id)).toEqual([idOf(1), idOf(2), idOf(3)]);
    expect(held.rows[1]).toMatchObject({ LastName: 'Masked' });
    expect(org.received.map(({ method, path, cost }) => `${method} ${path} ${cost}`)).toEqual([
      'GET /query 1',
      'PATCH /composite/sobjects 1',
    ]);
    expect(org.received[0]?.what).toBe('SELECT Id FROM Contact ORDER BY Id LIMIT 5');
    expect(org.counted(1)).toBe(1);
  });

  it('counts as Salesforce does: a Tooling request twice, a batch as many as it holds, a composite once, the login host nothing, SOAP once', async () => {
    const org = new WiredOrg([contacts(1)]);
    org.answerAll(Transport);
    const conn = connected();
    const costs = async (work: () => Promise<unknown>): Promise<number[]> => {
      const from = org.received.length;
      await work();
      return org.received.slice(from).map(({ cost }) => cost);
    };
    const post = (path: string, body: unknown) =>
      conn.request({
        method: 'POST',
        url: `/services/data/v66.0${path}`,
        body: JSON.stringify(body),
      });
    const reads = ['Contact', 'Account'].map((name) => ({
      method: 'GET',
      url: `/services/data/v66.0/sobjects/${name}/describe`,
      referenceId: name,
    }));

    expect(await costs(async () => conn.tooling.query('SELECT Id FROM WorkflowRule'))).toEqual([2]);
    expect(await costs(() => post('/composite/batch', { batchRequests: reads }))).toEqual([2]);
    expect(await costs(() => post('/composite', { compositeRequest: reads }))).toEqual([1]);
    expect(await costs(() => conn.identity())).toEqual([1, 0]);
    expect(await costs(() => conn.soap.getServerTimestamp())).toEqual([1]);
  });

  it('describes an object it holds with what it was told beside, and takes a delete of one it holds none of', async () => {
    const org = new WiredOrg([contacts(1)], {
      describes: { Contact: { custom: true }, ContactHistory: { name: 'ContactHistory' } },
    });
    org.answerAll(Transport);
    const conn = connected();

    const contact = await conn.describe('Contact');

    expect(contact).toMatchObject({ custom: true, undeletable: true });
    expect(contact.fields.map(({ name }) => name)).toContain('LastName');
    expect(await conn.describe('ContactHistory')).toEqual({ name: 'ContactHistory' });
    expect(
      await conn.request({
        method: 'DELETE',
        url: '/services/data/v66.0/composite/sobjects?ids=017A,017B',
      }),
    ).toEqual(['017A', '017B'].map((id) => ({ id, success: true, errors: [] })));
  });

  it('refuses an address it does not know, and one read of a composite without the others', async () => {
    const org = new WiredOrg([contacts(1)]);
    org.answerAll(Transport);
    const conn = connected();

    await expect(conn.request('/services/data/v66.0/nowhere')).rejects.toMatchObject({
      errorCode: 'NOT_FOUND',
    });
    const answer = await conn.request<{ hasErrors: boolean; results: unknown[] }>({
      method: 'POST',
      url: '/services/data/v66.0/composite/batch',
      body: JSON.stringify({
        batchRequests: ['v66.0/nowhere', 'v66.0/limits'].map((url) => ({ method: 'GET', url })),
      }),
    });

    expect(answer).toMatchObject({
      hasErrors: true,
      results: [{ statusCode: 400 }, { statusCode: 200 }],
    });
  });

  it('answers two orgs of one process each its own requests, who its session is among them', async () => {
    const address = {
      instanceUrl: 'https://other.my.salesforce.com',
      orgId: '00D000000000009AAA',
    };
    const [one, other] = [new WiredOrg([contacts(1)]), new WiredOrg([contacts(2)], { address })];
    answerTogether(Transport, [one, other]);

    const identity = await connected(address.instanceUrl).identity();
    const { records } = await connected().query('SELECT Id FROM Contact ORDER BY Id LIMIT 5');

    expect(identity.organization_id).toBe(address.orgId);
    expect(records).toHaveLength(1);
    expect([one.received.length, other.received.length]).toEqual([1, 2]);
    expect(() =>
      WiredOrg.answerOf([one], { method: 'GET', url: 'https://elsewhere.test/' }),
    ).toThrow('No org of the test answers on https://elsewhere.test/');
  });
});

describe('fakeSf', () => {
  it('answers the session of each alias, with no token in its display, and keeps each command', async () => {
    const address = {
      instanceUrl: 'https://other.my.salesforce.com',
      orgId: '00D000000000009AAA',
    };
    const { ran, module } = fakeSf({ OTHER: address });
    const run = module.exec as (
      command: string,
      options: unknown,
      done: (err: Error | null, stdout: string) => void,
    ) => void;
    const asked = (command: string): Promise<{ result: Record<string, unknown> }> =>
      new Promise((resolve) => {
        run(command, {}, (_err, stdout) => {
          resolve(JSON.parse(stdout) as { result: Record<string, unknown> });
        });
      });

    const display = await asked('org display --target-org OTHER --json');
    const token = await asked('org auth show-access-token --target-org ORG --json');

    expect(display.result).toMatchObject({ id: address.orgId, instanceUrl: address.instanceUrl });
    expect(display.result).not.toHaveProperty('accessToken');
    expect(token.result).toEqual({ accessToken: 'live-session-token' });
    expect(ran).toHaveLength(2);
  });
});
