import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrgSafetyTier } from '@sandforge/shared';
import type { ExternalBrowserAdapter } from '../../adapters/browser/ExternalBrowserAdapter.js';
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
import type { HandlerDeps } from './HandlerTypes.js';
import { MonitorOpsHandler } from './MonitorOpsHandler.js';

/*
 * A session that ends between two of Monitor's reads, over a real connection:
 * a local server stands in for the org, and takes one session at a time. The
 * read refused is asked once more, on a connection asked anew. Only `sf` is a
 * double.
 */

vi.mock('../../core/connection/sfRun.js', async (actual) => ({
  ...(await actual<typeof import('../../core/connection/sfRun.js')>()),
  askSf: vi.fn(),
}));

const ORG_ID = '00D000000000001AAA';

let server: Server;
/** The one session the org takes. */
let takes: string;
let orgManager: OrgManager;
let handler: MonitorOpsHandler;
/** What the org's changes say, in their order. */
let told: string[];

beforeEach(async () => {
  getConnectionPool().dispose();
  resetCircuitBreakers();
  resetConnectionValidation();
  forgetRefusedSessions();
  takes = 'first';
  let url = '';
  server = createServer((request, response) => {
    const path = request.url ?? '';
    const answer = (code: number, body: unknown): void => {
      response.writeHead(code, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (!`${request.headers.authorization ?? ''} ${path}`.includes(takes)) {
      answer(401, [{ message: 'Session expired or invalid', errorCode: 'INVALID_SESSION_ID' }]);
    } else if (path.includes('/limits')) {
      answer(200, { DailyApiRequests: { Max: 15_000, Remaining: 10_800 } });
    } else if (path.includes('/id/')) {
      answer(200, { user_id: '005000000000001AAA', organization_id: ORG_ID });
    } else {
      answer(200, { identity: `${url}/id/${ORG_ID}/005000000000001AAA` });
    }
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.mocked(askSf).mockImplementation(() =>
    Promise.resolve({
      stdout: JSON.stringify({ status: 0, result: { accessToken: takes, instanceUrl: url } }),
      stderr: '',
      runs: 1,
    }),
  );
  const vault = new Map<string, string>();
  const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
  configStore.initialize();
  orgManager = new OrgManager();
  const orgRegistry = new OrgRegistry(
    configStore,
    new SecretVault({
      get: (key) => Promise.resolve(vault.get(key)),
      store: (key, value) => Promise.resolve(void vault.set(key, value)),
      delete: (key) => Promise.resolve(void vault.delete(key)),
    }),
    orgManager,
  );
  await orgRegistry.saveOrg(
    {
      id: ORG_ID,
      alias: 'DEV',
      username: 'dev@example.invalid',
      instanceUrl: url,
      orgId: ORG_ID,
      orgType: 'Sandbox',
      authMethod: 'sfdx_import',
      safetyTier: OrgSafetyTier.LOW,
      appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
      metadata: { apiVersion: '66.0', edition: '' },
      status: 'connected',
      lastConnected: '2026-01-01T00:00:00.000Z',
      tags: [],
    },
    { loginUrl: url, instanceUrl: url, accessToken: 'first', username: 'dev@example.invalid' },
  );
  handler = new MonitorOpsHandler(
    {
      log: vi.fn(),
      broker: { postToWebview: vi.fn() },
      stateSync: {},
      orgManager,
      orgRegistry,
      configStore,
      authProvider: {},
      sfdxBridge: {},
      nextId: () => 'id',
    } as unknown as HandlerDeps,
    {} as ExternalBrowserAdapter,
  );
  // Read once: the connection is checked and held, its session taken.
  await handler.readOrgHealth(ORG_ID, ['apiLimits']);
  handler.forgetOrg(ORG_ID);
  told = [];
  orgManager.onOrgChange(({ type }) => told.push(type));
  takes = 'second';
});

afterEach(() => {
  server.closeAllConnections();
  server.close();
  forgetRefusedSessions();
  getConnectionPool().dispose();
  resetConnectionValidation();
});

describe("a reading of Monitor's past the end of the org's session", () => {
  it('offers no Reconnect of an org whose session it had renewed, and read', async () => {
    const [apiLimits] = await handler.readOrgHealth(ORG_ID, ['apiLimits']);

    expect(apiLimits).toMatchObject({ status: 'ok', message: 'API usage at 28%' });
    expect(orgManager.getOrg(ORG_ID)?.status).toBe('connected');
    expect(told).not.toContain('sessionEnded');
  });

  it('offers it once when the session could not be renewed', async () => {
    vi.mocked(askSf).mockRejectedValue(new Error('expired access/refresh token'));

    const [apiLimits] = await handler.readOrgHealth(ORG_ID, ['apiLimits']);

    expect(apiLimits?.status).toBe('unknown');
    expect(orgManager.getOrg(ORG_ID)?.status).toBe('expired');
    expect(told.filter((type) => type === 'sessionEnded')).toHaveLength(1);
  });
});
