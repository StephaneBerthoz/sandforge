import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrgSafetyTier, type ConnectionConfig, type SalesforceOrg } from '@sandforge/shared';
import {
  getConnectionPool,
  resetCircuitBreakers,
  resetConnectionValidation,
} from '../../core/connection/ConnectionHelper.js';
import { OrgManager } from '../../core/connection/OrgManager.js';
import { OrgRegistry } from '../../core/connection/OrgRegistry.js';
import { forgetRefusedSessions } from '../../core/connection/refusedSession.js';
import { askSf } from '../../core/connection/sfRun.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { SecretVault } from '../../core/storage/SecretVault.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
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
  /** Refuses every query to the user, whose session it takes all the same. */
  deniesQueries: boolean;
  /** What it says its refusals of a session are made of. */
  refusesAs: string;
}

async function anOrg(session: string): Promise<Org> {
  const org: Org = {
    server: createServer(),
    url: '',
    takes: session,
    endsAfter: Infinity,
    deniesQueries: false,
    refusesAs: 'application/json',
  };
  org.server.on('request', (request, response) => {
    const path = request.url ?? '';
    const answer = (status: number, body: unknown): void => {
      response.writeHead(status, {
        'content-type': status === 401 ? org.refusesAs : 'application/json',
      });
      response.end(JSON.stringify(body));
    };
    const session = `${request.headers.authorization ?? ''} ${path}`;
    if (!session.includes(org.takes)) {
      answer(401, [{ message: 'Session expired or invalid', errorCode: 'INVALID_SESSION_ID' }]);
    } else if (org.deniesQueries && path.includes('/query')) {
      answer(403, [{ message: 'user not allowed', errorCode: 'INSUFFICIENT_ACCESS' }]);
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
let orgManager: OrgManager;
let orgRegistry: OrgRegistry;
let posted: Array<{ type: string; payload: Record<string, unknown> }>;
let handler: CompareHandler;

function registered(id: string): SalesforceOrg {
  return {
    id,
    alias: id.toUpperCase(),
    username: `${id}@example.invalid`,
    instanceUrl: orgs[id as 'src' | 'dev'].url,
    orgId: `00D00000000000${id}`,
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
  const vault = new Map<string, string>();
  const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
  configStore.initialize();
  orgManager = new OrgManager();
  orgRegistry = new OrgRegistry(
    configStore,
    new SecretVault({
      get: (key) => Promise.resolve(vault.get(key)),
      store: (key, value) => Promise.resolve(void vault.set(key, value)),
      delete: (key) => Promise.resolve(void vault.delete(key)),
    }),
    orgManager,
  );
  for (const [id, org] of Object.entries(orgs)) {
    const session: ConnectionConfig = {
      loginUrl: org.url,
      instanceUrl: org.url,
      accessToken: org.takes,
      username: `${id}@example.invalid`,
    };
    await orgRegistry.saveOrg(registered(id), session);
  }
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
    orgManager,
    orgRegistry,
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

/** The status each org is shown with. */
const shown = (): Record<string, string> =>
  Object.fromEntries(orgManager.getAllOrgs().map(({ id, status }) => [id, status]));

/** What a refusal starts beside the operation it fails is done. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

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

  it('is said by its code alone where the refusal came as text, which jsforce reads no code in', async () => {
    orgs.dev.refusesAs = 'text/plain';
    orgs.dev.endsAfter = 1;

    await comparePermissions();

    expect(posted).toHaveLength(1);
    expect(posted[0]!.payload).toMatchObject({ code: 'ORG_AUTH_EXPIRED', orgId: 'dev' });
  });

  it('is renewed as the same operation is asked again, at once', async () => {
    orgs.dev.endsAfter = 1;
    await comparePermissions();
    await comparePermissions();

    expect(posted.map(({ type }) => type)).toEqual([
      'compare:error',
      'compare:permissions:response',
    ]);
    expect((await orgRegistry.getCredentials('dev'))?.accessToken).toBe('session-of-dev-renewed');
    expect(shown()).toEqual({ src: 'connected', dev: 'connected' });
  });

  it.each(['src', 'dev'] as const)(
    'shows the org that refused it as expired, and the other as it was: %s',
    async (ended) => {
      const told: string[] = [];
      orgManager.onOrgChange(({ type, orgId }) => told.push(`${type} ${orgId}`));
      orgs[ended].endsAfter = 1;

      await comparePermissions();

      const expected = { src: 'connected', dev: 'connected', [ended]: 'expired' };
      await vi.waitFor(() => expect(shown()).toEqual(expected));
      expect(told).toEqual([`sessionEnded ${ended}`]);
      // Every panel opened loads the registered orgs again.
      orgRegistry.loadAll();
      expect(shown()).toEqual(expected);
    },
  );

  it('leaves an org connected that refuses the user a read, and takes the session', async () => {
    orgs.dev.deniesQueries = true;

    await comparePermissions();
    await settled();

    expect(posted).toHaveLength(1);
    expect(shown()).toEqual({ src: 'connected', dev: 'connected' });
  });
});
