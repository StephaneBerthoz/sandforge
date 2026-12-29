/**
 * What a command line's count of the requests it sent an org says, against
 * what the org counted: six runs asked live, each a seed, a clone or the
 * removal of one, the org's `/limits` read before and three minutes after.
 * Each run sent the requests a window below names, as the process sent
 * them, through the session's real load of the org — `sf org display`, then
 * the token's read through `sf` —, its real connection and its real count,
 * over a transport the fake org answers.
 *
 * The org counted each call once, a Tooling request twice, the identity URL
 * on the login host not at all, and each `sf` command that loaded it once:
 * what the count says must be what the org counted, less the two requests
 * of the tool that read its `/limits` and its records around the run, and
 * less the `sf org display` loading an org ran a second time then.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import jsforce from 'jsforce';
import type { Connection } from 'jsforce';

/**
 * The `sf` CLI as CLI 2.150 answers, and each command run: `org display`
 * hides the token, `org auth show-access-token` gives it. The same answers
 * whichever way a command is run: by `execFile`, or by `exec` under Windows.
 * No real `sf` runs.
 */
const sf = vi.hoisted(() => {
  const ran: string[] = [];
  const answerOf = (command: string): string => {
    ran.push(command);
    return JSON.stringify({
      result: command.includes('show-access-token')
        ? { accessToken: 'live-session-token' }
        : {
            id: '00D000000000001AAA',
            instanceUrl: 'https://example.my.salesforce.com',
            username: 'user@example.com',
            accessToken: "[REDACTED] Use 'sf org auth show-access-token' to view",
          },
    });
  };
  const module = {
    execFile: (
      _file: string,
      args: readonly string[],
      _options: unknown,
      done: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      const stdout = answerOf(args.join(' '));
      queueMicrotask(() => done(null, stdout, ''));
      return { pid: ANOTHER_PID };
    },
    exec: (
      command: string,
      _options: unknown,
      done: (err: Error | null, stdout: string, stderr: string) => void,
    ) => {
      const stdout = answerOf(command);
      queueMicrotask(() => done(null, stdout, ''));
      return { pid: ANOTHER_PID };
    },
  };
  return { ran, module };
});
vi.mock('child_process', () => sf.module);

import { CONNECTING_REQUESTS } from '../src/modules/dataops/empty/emptyCost.js';
import { RequestTally, tallied } from '../src/core/connection/requestTally.js';
import { ANOTHER_PID } from '../src/test/otherProcesses.js';
import { createPanelHost } from './panelHost.js';
import { countRequests, loadOrg, makeConn } from './sfSession.js';

const ORG_ID = '00D000000000001AAA';
const USER_ID = '005000000000001AAA';
const INSTANCE = 'https://example.my.salesforce.com';
/** The identity URL a sandbox's API version root names: on the login host. */
const IDENTITY_URL = `https://test.salesforce.com/id/${ORG_ID}/${USER_ID}`;

/** What the tool that read the org's `/limits` around each run sent it: one query before, one after. */
const LAUNCHER = 2;

/** The display of the org the token's read asked again when the runs were measured, and no longer does. */
const SECOND_DISPLAY = 1;

/**
 * One call a run sent, as the command line sends it: a REST call through
 * the connection's `request`, by its method and path from the API's version
 * root; a Tooling query; who the run writes as, the version root then the
 * identity URL; a call of the partner API's SOAP endpoint, as the org's
 * clock and an undelete are; one of the Metadata API's.
 */
type Call =
  | `${'GET' | 'POST' | 'DELETE'} /${string}`
  | 'tooling'
  | 'identity'
  | 'soap'
  | 'metadata';

interface Window {
  run: string;
  /** What the org counted, `/limits` before less `/limits` after, less the read after. */
  delta: number;
  /** The orgs the command loaded, in order: the last is the one counted. */
  loads: number;
  /** What the process sent the org's instance, apart from `sf`. */
  instance: number;
  /** Of them, Tooling requests. */
  tooling: number;
  /** Identity URLs on the login host. */
  identity: number;
  /**
   * What the count said of it before it weighed anything: every request the
   * process sent, the identity URL on the login host among them.
   */
  saidBefore: number;
  calls: ReadonlyArray<readonly [Call, number]>;
}

/** The six runs, each call as the process sent it to the org counted. */
const WINDOWS: readonly Window[] = [
  {
    run: 'a seed of 25 accounts',
    delta: 43,
    loads: 1,
    instance: 35,
    tooling: 3,
    identity: 1,
    saidBefore: 36,
    calls: [
      ['POST /composite', 13],
      ['GET /query', 8],
      ['GET /sobjects/Account/describe', 3],
      ['tooling', 3],
      ['GET /sobjects', 2],
      ['GET /limits', 1],
      ['identity', 1],
      ['POST /composite/sobjects', 1],
      ['GET /queryAll', 1],
      ['soap', 1],
      ['GET /sobjects/ContentDocumentLink/describe', 1],
    ],
  },
  {
    run: 'a seed of 200 records a trigger cuts into four calls',
    delta: 38,
    loads: 1,
    instance: 30,
    tooling: 3,
    identity: 1,
    saidBefore: 31,
    calls: [
      ['GET /query', 8],
      ['POST /composite', 5],
      ['POST /composite/sobjects', 4],
      ['GET /sobjects/Probe__c/describe', 3],
      ['tooling', 3],
      ['GET /sobjects', 2],
      ['GET /limits', 1],
      ['identity', 1],
      ['GET /queryAll', 1],
      ['soap', 1],
      ['GET /sobjects/ContentDocumentLink/describe', 1],
    ],
  },
  {
    run: "a clone's dry run, its target",
    delta: 79,
    loads: 2,
    instance: 69,
    tooling: 5,
    identity: 0,
    saidBefore: 69,
    calls: [
      ['GET /query', 41],
      ['tooling', 5],
      ['GET /limits', 2],
      ...describes(19),
      ['metadata', 1],
      ['GET /ui-api/object-info/Account/picklist-values/012000000000001AAA', 1],
    ],
  },
  {
    run: "a clone's run, its target",
    delta: 121,
    loads: 2,
    instance: 111,
    tooling: 5,
    identity: 1,
    saidBefore: 112,
    calls: [
      ['GET /query', 56],
      ['POST /composite', 13],
      ['tooling', 5],
      ['POST /composite/sobjects', 4],
      ...describes(6, 2),
      ...describes(13),
      ['GET /limits', 2],
      ['metadata', 1],
      ['identity', 1],
      ['GET /ui-api/object-info/Account/picklist-values/012000000000001AAA', 1],
      ['GET /sobjects', 1],
      ['GET /sobjects/ContentDocumentLink/describe', 1],
      ['GET /queryAll', 1],
    ],
  },
  {
    run: "a seed's removal",
    delta: 75,
    loads: 1,
    instance: 67,
    tooling: 3,
    identity: 0,
    saidBefore: 67,
    calls: [
      ['GET /query', 59],
      ['tooling', 3],
      ['soap', 2],
      ['GET /sobjects/Account/describe', 1],
      ['GET /sobjects', 1],
      ['DELETE /composite/sobjects', 1],
    ],
  },
  {
    run: "a clone's removal",
    delta: 136,
    loads: 1,
    instance: 128,
    tooling: 3,
    identity: 0,
    saidBefore: 128,
    calls: [
      ['GET /query', 112],
      ['DELETE /composite/sobjects', 4],
      ['tooling', 3],
      ['soap', 2],
      ...describes(6),
      ['GET /sobjects', 1],
    ],
  },
];

/** `objects` describes of as many objects, each read `times` times. */
function describes(objects: number, times = 1): Array<readonly [Call, number]> {
  return Array.from(
    { length: objects },
    (_, i) => [`GET /sobjects/Object${i}__c/describe`, times] as const,
  );
}

/** The SOAP envelope an API answers `method` with, its result inside. */
function soapAnswer(method: string, result: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">' +
    `<soapenv:Body><${method}Response>${result}</${method}Response>` +
    '</soapenv:Body></soapenv:Envelope>'
  );
}

/**
 * `conn` answered by the fake org at its transport, where every HTTP request
 * jsforce sends ends up, and the URL of each that reached it.
 */
function wired(conn: Connection): string[] {
  const wire: string[] = [];
  conn._transport.httpRequest = ((request: { url: string; body?: unknown }) => {
    wire.push(request.url);
    const path = new URL(request.url).pathname;
    const body = typeof request.body === 'string' ? request.body : '';
    const xml = (method: string, result: string) => ({
      statusCode: 200,
      headers: { 'content-type': 'text/xml;charset=UTF-8' },
      body: soapAnswer(method, result),
    });
    const json = (answer: unknown) => ({
      statusCode: 200,
      headers: { 'content-type': 'application/json;charset=UTF-8' },
      body: JSON.stringify(answer),
    });
    const response = path.startsWith('/services/Soap/m/')
      ? xml('listMetadata', '')
      : path.startsWith('/services/Soap/')
        ? body.includes('<getServerTimestamp')
          ? xml(
              'getServerTimestamp',
              '<result><timestamp>2026-12-01T10:00:00.000Z</timestamp></result>',
            )
          : xml('undelete', '<result><success>true</success></result>')
        : path === '/services/data/v66.0'
          ? json({ identity: IDENTITY_URL })
          : path.startsWith('/id/')
            ? json({ id: IDENTITY_URL, user_id: USER_ID, organization_id: ORG_ID })
            : json({ totalSize: 0, done: true, records: [] });
    return Object.assign(Promise.resolve(response), { stream: () => new PassThrough() });
  }) as unknown as Connection['_transport']['httpRequest'];
  return wire;
}

/** Send `call` through `conn`, as the command line sends it. */
async function send(conn: Connection, call: Call): Promise<void> {
  switch (call) {
    case 'tooling':
      await conn.tooling.query('SELECT Id FROM FlowDefinitionView');
      return;
    case 'identity':
      await conn.identity();
      return;
    case 'soap':
      await conn.soap.getServerTimestamp();
      return;
    case 'metadata':
      await conn.metadata.list([{ type: 'Flow' }]);
      return;
    default: {
      const [method, url] = call.split(' ') as ['GET' | 'POST' | 'DELETE', string];
      await conn.request({ method, url, ...(method === 'POST' ? { body: '{}' } : {}) });
    }
  }
}

/**
 * The orgs a run loads, the last its target, and a connection to each made
 * as the command line makes it, counted from then on: the target's
 * connection and its count, what reached its transport, and each `sf`
 * command run.
 */
async function loaded(loads: number) {
  const orgs = [];
  for (let i = 0; i < loads; i++) orgs.push(await loadOrg(i === loads - 1 ? 'TARGET' : 'SOURCE'));
  const conns = orgs.map((org) => makeConn(org));
  const wires = conns.map(wired);
  const counts = conns.map(countRequests);
  const last = conns.length - 1;
  return {
    session: orgs[last]!,
    conn: conns[last]!,
    wire: wires[last]!,
    sent: counts[last]!,
  };
}

describe('the requests a command line says it sent an org, as the org counted them', () => {
  beforeEach(() => {
    sf.ran.length = 0;
  });

  it.each(WINDOWS.map((window) => [window.run, window] as const))(
    'says what the org counted of %s',
    async (_run, window) => {
      const { conn, wire, sent } = await loaded(window.loads);

      for (const [call, times] of window.calls) {
        for (let i = 0; i < times; i++) await send(conn, call);
      }

      // The run as it went: what reached the instance, of it Tooling, and
      // the identity URL on the login host; two `sf` commands an org.
      const onInstance = wire.filter((url) => url.startsWith(`${INSTANCE}/`));
      expect(onInstance).toHaveLength(window.instance);
      expect(onInstance.filter((url) => url.includes('/tooling/'))).toHaveLength(window.tooling);
      expect(wire.filter((url) => url.startsWith('https://test.salesforce.com/id/'))).toHaveLength(
        window.identity,
      );
      expect(sf.ran).toHaveLength(2 * window.loads);
      // What the org counted of it, the tool's own requests set apart.
      expect(window.instance + window.identity).toBe(window.saidBefore);
      expect(sent()).toBe(window.delta - LAUNCHER - SECOND_DISPLAY);
    },
  );

  it("counts the sf commands once for an org whose checkpoint reads through a connection of its own, as a seed's does", async () => {
    const [seed] = WINDOWS;
    const { session, conn, sent } = await loaded(1);
    const checkpoint = makeConn(session);
    wired(checkpoint);
    const sentByCheckpoint = countRequests(checkpoint);

    for (const [call, times] of seed!.calls) {
      for (let i = 0; i < times; i++) await send(conn, call);
    }
    await send(checkpoint, 'GET /query');
    await send(checkpoint, 'tooling');

    // The run's, as the org counted them, and the checkpoint's three.
    expect(sent() + sentByCheckpoint()).toBe(seed!.delta - LAUNCHER - SECOND_DISPLAY + 3);
  });

  it('counts the sf commands that load an org in the count of the command that runs, and not again with its connection', async () => {
    const tally = new RequestTally();

    const own = await tallied(tally, async () => {
      const conn = makeConn(await loadOrg('TARGET'));
      wired(conn);
      const sent = countRequests(conn);
      tally.count(conn);
      await send(conn, 'GET /query');
      return sent();
    });

    expect(own).toBe(1);
    expect(tally.sent()).toBe(2 + 1);
  });

  it('counts the sf commands that load an org the handlers read through connections of their own, as an emptying does, and prices them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-connecting-'));
    const organization = {
      Id: ORG_ID,
      Name: 'Example',
      OrganizationType: 'Enterprise Edition',
      IsSandbox: true,
    };
    const answered = vi.spyOn(jsforce.Connection.prototype, 'request').mockImplementation(((
      request: string | { url: string },
    ) => {
      const url = typeof request === 'string' ? request : request.url;
      if (url.includes('/query')) {
        return Promise.resolve({ totalSize: 1, done: true, records: [organization] });
      }
      return Promise.resolve(
        url.includes('/id/')
          ? { id: IDENTITY_URL, user_id: USER_ID, organization_id: ORG_ID }
          : { identity: IDENTITY_URL },
      );
    }) as unknown as Connection['request']);
    try {
      const host = createPanelHost({ storeDir: dir, log: () => undefined });
      await host.connect('TARGET');

      // Two `sf` commands, the version root an identity reads and the
      // Organization record beside it.
      expect(sf.ran).toHaveLength(2);
      expect(host.connectingRequests?.()).toBe(2 + 2);
      expect(CONNECTING_REQUESTS.connect).toBe(2 + 2);
    } finally {
      answered.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
