import type { Connection } from 'jsforce';
import { describe, expect, it, vi } from 'vitest';

import {
  countingFor,
  RequestBoundError,
  RequestTally,
  tallied,
  tallyInForce,
} from './requestTally.js';

const INSTANCE = 'https://example.my.salesforce.com';
const LIMITS = `${INSTANCE}/services/data/v66.0/limits`;

/** A connection whose REST and SOAP calls the org answers, and the URL of each it received. */
function connected(): { conn: Connection; received: string[] } {
  const received: string[] = [];
  const answer = (call: string | { url: string }): Promise<string> => {
    received.push(typeof call === 'string' ? call : call.url);
    return Promise.resolve('answered');
  };
  const conn = {
    instanceUrl: INSTANCE,
    request: vi.fn(answer),
    _transport: { httpRequest: vi.fn(answer) },
  } as unknown as Connection;
  return { conn, received };
}

const soapOf = (conn: Connection): unknown =>
  conn._transport.httpRequest({ method: 'POST', url: `${INSTANCE}/services/Soap/u/66.0` });

describe('RequestTally', () => {
  it('counts what every connection it is handed sends, REST and SOAP, once however often it is handed over', async () => {
    const tally = new RequestTally();
    const [one, other] = [connected(), connected()];
    tally.count(one.conn);
    tally.count(other.conn);
    tally.count(one.conn);
    tally.add(2);

    await one.conn.request(LIMITS);
    soapOf(one.conn);
    await other.conn.request(`${INSTANCE}/services/data/v66.0/tooling/query?q=SELECT+Id`);

    // Two of `sf`, one REST, one SOAP, and a Tooling request, which the org counts twice.
    expect(tally.sent()).toBe(2 + 1 + 1 + 2);
    expect(tally.counting(one.conn)).toBe(true);
    expect(tally.counting(connected().conn)).toBe(false);
  });

  it('counts nothing of a connection that sends nothing, and says so', () => {
    const tally = new RequestTally();
    const standIn = {} as Connection;
    tally.count(standIn);

    expect(tally.counting(standIn)).toBe(false);
    expect(tally.sent()).toBe(0);
  });

  it('sends no call past its bound, nor into what it keeps for what the work owes, and says it was cut', async () => {
    const tally = new RequestTally();
    const { conn, received } = connected();
    tally.count(conn);
    tally.holdTo(3, () => 1);

    await conn.request(LIMITS);
    await conn.request(LIMITS);
    expect(tally.cut).toBe(false);
    await expect(conn.request(LIMITS)).rejects.toThrow(RequestBoundError);
    expect(() => soapOf(conn)).toThrow('not sent: it would go past the 3 requests');
    // A caller that reads the answer as a stream meets the same error.
    expect(() => conn.request(LIMITS).stream()).toThrow(RequestBoundError);

    expect(received).toHaveLength(2);
    expect(tally.cut).toBe(true);
  });

  it('sends what the org is owed whatever is left, and nothing more once it was given', async () => {
    const tally = new RequestTally();
    const { conn, received } = connected();
    tally.count(conn);
    tally.holdTo(1);
    await conn.request(LIMITS);

    await expect(tally.owed(() => conn.request(LIMITS))).resolves.toBe('answered');
    await expect(tally.owed(() => Promise.reject(new Error('the org refused it')))).rejects.toThrow(
      'the org refused it',
    );
    await expect(conn.request(LIMITS)).rejects.toThrow(RequestBoundError);

    expect(received).toHaveLength(2);
  });

  it('holds nothing once it is held to no bound, and forgets it was cut', async () => {
    const tally = new RequestTally();
    const { conn } = connected();
    tally.count(conn);
    tally.holdTo(0);
    await expect(conn.request(LIMITS)).rejects.toThrow(RequestBoundError);

    tally.holdTo(undefined);

    await expect(conn.request(LIMITS)).resolves.toBe('answered');
    expect(tally.cut).toBe(false);
  });
});

describe('tallied', () => {
  it('is in force in the work it runs, across its awaits, and nowhere beside it', async () => {
    const tally = new RequestTally();
    const beside = Promise.resolve().then(() => tallyInForce());

    const within = await tallied(tally, async () => {
      await Promise.resolve();
      return tallyInForce();
    });

    expect(within).toBe(tally);
    expect(await beside).toBeUndefined();
    expect(tallyInForce()).toBeUndefined();
  });
});

describe('countingFor', () => {
  it('counts a work of its own from where it begins, what was sent for it before among it', async () => {
    const { conn, received } = connected();

    const sent = await countingFor({ most: 4, already: 2 }, async (requests) => {
      tallyInForce()?.count(conn);
      await conn.request(LIMITS);
      await conn.request(LIMITS);
      await expect(conn.request(LIMITS)).rejects.toThrow(RequestBoundError);
      expect(requests.counting(conn)).toBe(true);
      return requests.sent();
    });

    expect(sent).toBe(4);
    expect(received).toHaveLength(2);
  });

  it('counts in the tally of the command it is part of, its bound on what it sends alone, and lifts it', async () => {
    const command = new RequestTally();
    const { conn } = connected();
    command.count(conn);
    await conn.request(LIMITS);
    await conn.request(LIMITS);

    const sent = await tallied(command, () =>
      countingFor({ most: 1 }, async (requests) => {
        await conn.request(LIMITS);
        await expect(conn.request(LIMITS)).rejects.toThrow(RequestBoundError);
        return requests.sent();
      }),
    );
    await conn.request(LIMITS);

    expect(sent).toBe(1);
    expect(command.sent()).toBe(4);
  });

  it('lifts its bound of a work that fails', async () => {
    const command = new RequestTally();
    const { conn } = connected();
    command.count(conn);

    await tallied(command, () =>
      expect(
        countingFor({ most: 0 }, () => Promise.reject(new Error('it failed'))),
      ).rejects.toThrow('it failed'),
    );

    await expect(conn.request(LIMITS)).resolves.toBe('answered');
  });
});
