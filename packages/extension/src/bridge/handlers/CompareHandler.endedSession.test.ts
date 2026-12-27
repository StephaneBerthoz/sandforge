import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrgSafetyTier, type ConnectionConfig, type SalesforceOrg } from '@sandforge/shared';
import {
  getConnectionPool,
  resetCircuitBreakers,
  resetConnectionValidation,
} from '../../core/connection/ConnectionHelper.js';
import { forgetRefusedSessions } from '../../core/connection/refusedSession.js';
import { askSf } from '../../core/connection/sfRun.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { CompareHandler } from './CompareHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';

/*
 * A session that ends part way through an operation on two orgs, over real
 * connections: a local server stands in for each org, and takes one session
 * at a time. Only `sf` is a double, which gives the session the org takes.
 */

vi.mock('../../core/connection/sfRun.js', async (actual) => ({
  ...(await actual<typeof import('../../core/connection/sfRun.js')>()),
  askSf: vi.fn(),
}));

/** The stand-in of an org. */
interface Org {
  server: Server;
  url: string;
  /** The one session it takes. */
  takes: string;
  /** Ends that session once this many queries were answered. */
  endsAfter: number;
}

async function anOrg(session: string): Promise<Org> {
  const org: Org = { server: createServer(), url: '', takes: session, endsAfter: Infinity };
  org.server.on('request', (request, response) => {
    const path = request.url ?? '';
    const answer = (status: number, body: unknown): void => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    const session = `${request.headers.authorization ?? ''} ${path}`;
    if (!session.includes(org.takes)) {
      answer(401, [{ message: 'Session expired or invalid', errorCode: 'INVALID_SESSION_ID' }]);
    } else if (path.includes('/query')) {
      org.endsAfter -= 1;
      if (org.endsAfter === 0) org.takes = `${org.takes}-renewed`;
      answer(200, { totalSize: 0, done: true, records: [] });
    } else if (path.includes('/id/')) {
      answer(200, { user_id: '005000000000001AAA', organization_id: '00D000000000001AAA' });
    } else {
      answer(200, { identity: `${org.url}/id/00D000000000001AAA/005000000000001AAA` });
    }
  });
  await new Promise<void>((listening) => org.server.listen(0, '127.0.0.1', listening));
  org.url = `http://127.0.0.1:${(org.server.address() as AddressInfo).port}`;
  return org;
}

let orgs: Record<'src' | 'dev', Org>;
let sessions: Record<string, ConnectionConfig>;
let posted: Array<{ type: string; payload: Record<string, unknown> }>;
let handler: CompareHandler;

function registered(id: string): SalesforceOrg {
  return {
    id,
    alias: id.toUpperCase(),
    username: `${id}@example.invalid`,
    instanceUrl: sessions[id]!.instanceUrl!,
    orgId: '00D000000000001AAA',
    orgType: 'Sandbox',
    authMethod: 'sfdx_import',
    safetyTier: OrgSafetyTier.LOW,
    appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '66.0', edition: '' },
    status: 'connected',
    lastConnected: '2026-01-01T00:00:00.000Z',
    tags: [],
  };
}

beforeEach(async () => {
  getConnectionPool().dispose();
  resetCircuitBreakers();
  resetConnectionValidation();
  forgetRefusedSessions();
  orgs = { src: await anOrg('session-of-src'), dev: await anOrg('session-of-dev') };
  sessions = Object.fromEntries(
    Object.entries(orgs).map(([id, org]) => [
      id,
      {
        loginUrl: org.url,
        instanceUrl: org.url,
        accessToken: org.takes,
        username: `${id}@example.invalid`,
      },
    ]),
  );
  vi.mocked(askSf).mockImplementation((args) => {
    const org = orgs[args.some((word) => word.startsWith('src')) ? 'src' : 'dev'];
    return Promise.resolve({
      stdout: JSON.stringify({
        status: 0,
        result: { accessToken: org.takes, instanceUrl: org.url },
      }),
      stderr: '',
      runs: 1,
    });
  });
  posted = [];
  handler = new CompareHandler({
    log: vi.fn(),
    broker: { postToWebview: (message: never) => posted.push(message) },
    orgManager: { getOrg: registered, updateStatus: vi.fn() },
    orgRegistry: {
      getCredentials: (id: string) => Promise.resolve(sessions[id]),
      saveOrg: (org: SalesforceOrg, session: ConnectionConfig) => {
        sessions[org.id] = session;
        return Promise.resolve();
      },
      getConnection: registered,
    },
    nextId: () => String(posted.length),
  } as unknown as HandlerDeps);
});

afterEach(() => {
  for (const { server } of Object.values(orgs)) {
    server.closeAllConnections();
    server.close();
  }
  forgetRefusedSessions();
  getConnectionPool().dispose();
  resetConnectionValidation();
});

const comparePermissions = (): Promise<boolean> =>
  handler.handle(
    inboundRequest({
      id: `req-${posted.length}`,
      type: 'compare:permissions',
      timestamp: Date.now(),
      payload: { sourceOrgId: 'src', targetOrgId: 'dev' },
    }),
  );

describe('a session that ends part way through an operation on two orgs', () => {
  it.each(['src', 'dev'] as const)(
    'names the org whose call was refused, for the page to offer its Reconnect: %s',
    async (ended) => {
      orgs[ended].endsAfter = 1;

      await comparePermissions();

      expect(posted).toHaveLength(1);
      const { type, payload } = posted[0]!;
      expect(type).toBe('compare:error');
      expect(payload.code).toBe('ORG_AUTH_EXPIRED');
      expect(payload.orgId).toBe(ended);
      expect(payload.message).toContain(
        `The session with "${ended.toUpperCase()}" expired while it was used.`,
      );
    },
  );

  it('is renewed as the same operation is asked again, at once', async () => {
    orgs.dev.endsAfter = 1;
    await comparePermissions();
    await comparePermissions();

    expect(posted.map(({ type }) => type)).toEqual([
      'compare:error',
      'compare:permissions:response',
    ]);
    expect(sessions.dev!.accessToken).toBe('session-of-dev-renewed');
  });
});
