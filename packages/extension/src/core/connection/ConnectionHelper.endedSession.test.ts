import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrgSafetyTier, type SalesforceOrg } from '@sandforge/shared';
import { ConfigStore } from '../storage/ConfigStore.js';
import { SecretVault } from '../storage/SecretVault.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import {
  connectionAnnouncing,
  getConnectionPool,
  getJsforceConnection,
  resetCircuitBreakers,
  resetConnectionValidation,
  sessionRefusedOn,
} from './ConnectionHelper.js';
import { OrgManager } from './OrgManager.js';
import { OrgRegistry } from './OrgRegistry.js';
import { forgetRefusedSessions } from './refusedSession.js';
import { askSf } from './sfRun.js';

/*
 * What becomes of an org whose session ends while a connection to it is in
 * use, over a real connection: a local server stands in for the org, and takes
 * one session at a time. Only `sf` is a double.
 */

vi.mock('./sfRun.js', async (actual) => ({
  ...(await actual<typeof import('./sfRun.js')>()),
  askSf: vi.fn(),
}));

let server: Server;
let url: string;
/** The one session the org takes. */
let takes: string;
let orgManager: OrgManager;
let orgRegistry: OrgRegistry;

const org = (): SalesforceOrg => ({
  id: 'dev',
  alias: 'DEV',
  username: 'dev@example.invalid',
  instanceUrl: url,
  orgId: 'dev',
  orgType: 'Sandbox',
  authMethod: 'sfdx_import',
  safetyTier: OrgSafetyTier.LOW,
  appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
  metadata: { apiVersion: '66.0', edition: '' },
  status: 'connected',
  lastConnected: '2026-01-01T00:00:00.000Z',
  tags: [],
});

const session = (accessToken: string) => ({ loginUrl: url, instanceUrl: url, accessToken });
const connect = (options?: Parameters<typeof getJsforceConnection>[3]) =>
  getJsforceConnection('dev', orgRegistry, orgManager, options);
const status = () => orgManager.getOrg('dev')?.status;
/** What a refusal starts beside the call it fails is done. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(async () => {
  getConnectionPool().dispose();
  resetCircuitBreakers();
  resetConnectionValidation();
  forgetRefusedSessions();
  takes = 'first';
  server = createServer((request, response) => {
    const path = request.url ?? '';
    const answer = (code: number, body: unknown): void => {
      response.writeHead(code, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (!`${request.headers.authorization ?? ''} ${path}`.includes(takes)) {
      answer(401, [{ message: 'Session expired or invalid', errorCode: 'INVALID_SESSION_ID' }]);
    } else if (path.includes('/query')) {
      answer(200, { totalSize: 0, done: true, records: [] });
    } else if (path.includes('/id/')) {
      answer(200, { user_id: '005000000000001AAA', organization_id: 'dev' });
    } else {
      answer(200, { identity: `${url}/id/00D000000000001AAA/005000000000001AAA` });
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
  orgRegistry = new OrgRegistry(
    configStore,
    new SecretVault({
      get: (key) => Promise.resolve(vault.get(key)),
      store: (key, value) => Promise.resolve(void vault.set(key, value)),
      delete: (key) => Promise.resolve(void vault.delete(key)),
    }),
    orgManager,
  );
  await orgRegistry.saveOrg(org(), session('first'));
});

afterEach(() => {
  server.closeAllConnections();
  server.close();
  forgetRefusedSessions();
  getConnectionPool().dispose();
  resetConnectionValidation();
});

describe('an org that ends the session of a connection in use', () => {
  it('is expired as its refusal comes in, and connected again by the next connection', async () => {
    const conn = await connect();
    takes = 'second';

    await expect(conn.query('SELECT Id FROM Account')).rejects.toThrow();
    await vi.waitFor(() => expect(status()).toBe('expired'));

    await connect();
    expect(status()).toBe('connected');
    expect((await orgRegistry.getCredentials('dev'))?.accessToken).toBe('second');
  });

  it('is connected again by a check its session passes: the org takes the one it refused', async () => {
    const conn = await connect();
    takes = 'second';
    await expect(conn.query('SELECT Id FROM Account')).rejects.toThrow();
    await vi.waitFor(() => expect(status()).toBe('expired'));
    takes = 'first';

    await connect();

    expect(status()).toBe('connected');
  });

  it('stays connected when it was reconnected before the old session was refused', async () => {
    const conn = await connect();
    takes = 'second';
    await orgRegistry.saveOrg(org(), session('second'));

    await expect(conn.query('SELECT Id FROM Account')).rejects.toThrow();
    await settled();

    expect(status()).toBe('connected');
  });

  it('is expired with no Reconnect to offer when it is a scratch org past its date', async () => {
    const past = { ...org().metadata, expirationDate: '2020-01-31' };
    await orgRegistry.saveOrg({ ...org(), orgType: 'Scratch', metadata: past });
    const told: string[] = [];
    orgManager.onOrgChange(({ type }) => told.push(type));
    const conn = await connect();
    takes = 'second';

    await expect(conn.query('SELECT Id FROM Account')).rejects.toThrow();

    await vi.waitFor(() => expect(status()).toBe('expired'));
    expect(told).toEqual(['statusChanged']);
  });

  it('is expired by a refusal met under a name announced to the org', async () => {
    const announced = await connectionAnnouncing(await connect(), 'a-client');
    takes = 'second';

    await expect(announced.query('SELECT Id FROM Account')).rejects.toThrow();

    await vi.waitFor(() => expect(status()).toBe('expired'));
  });

  it('is expired by a refusal its stream of events met, and its session checked as it reopens', async () => {
    const conn = await connect();
    takes = 'second';

    sessionRefusedOn(conn);
    await vi.waitFor(() => expect(status()).toBe('expired'));
    await connect();

    expect(status()).toBe('connected');
    expect((await orgRegistry.getCredentials('dev'))?.accessToken).toBe('second');
  });

  describe('met by who asks for the session again', () => {
    /** What the org's changes said, of each refusal its caller asks again after. */
    const refusedThenAsked = async (
      refuse: (conn: Awaited<ReturnType<typeof connect>>) => Promise<unknown>,
    ): Promise<string[]> => {
      const told: string[] = [];
      orgManager.onOrgChange(({ type }) => told.push(type));
      const conn = await connect({ readsAgain: true });
      takes = 'second';
      await refuse(conn);
      await vi.waitFor(() => expect(status()).toBe('expired'));
      expect(told).toEqual(['statusChanged']);
      await connect().catch(() => undefined);
      return told;
    };
    const ways = [
      ['a call', (conn) => expect(conn.query('SELECT Id FROM Account')).rejects.toThrow()],
      ['a stream of events', async (conn) => sessionRefusedOn(conn)],
    ] satisfies Array<[string, Parameters<typeof refusedThenAsked>[0]]>;

    it.each(ways)('offers no Reconnect once it is renewed: %s', async (_way, refuse) => {
      const told = await refusedThenAsked(refuse);

      expect(status()).toBe('connected');
      expect(told).not.toContain('sessionEnded');
    });

    it.each(ways)('offers it once, when it could not be renewed: %s', async (_way, refuse) => {
      vi.mocked(askSf).mockRejectedValue(new Error('expired access/refresh token'));

      const told = await refusedThenAsked(refuse);
      await connect().catch(() => undefined);

      expect(status()).toBe('expired');
      expect(told.filter((type) => type === 'sessionEnded')).toHaveLength(1);
    });
  });
});

/** The sources of the extension that a build ships. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'test' ? [] : sources(path);
    return /(?<!\.test)\.ts$/.test(entry.name) ? [path] : [];
  });
}

describe('the connection of every module', () => {
  it('comes from here, where a refusal is heard: no module makes one of its own', () => {
    const src = join(__dirname, '..', '..');
    const makes =
      /\b(?:proxiedConnection|sessionConnection|connectionAnnouncing)\(|new \w*\.?Connection\(/;

    const makers = sources(src)
      .filter((path) => !path.startsWith(__dirname) && makes.test(readFileSync(path, 'utf8')))
      .map((path) => relative(src, path).split(sep).join('/'));

    // Organizations asks an org not registered yet what it is; Real-Time names
    // itself on the session of a connection taken here, which hears it too.
    expect(makers.sort()).toEqual([
      'bridge/handlers/OrgHandler.ts',
      'bridge/handlers/RealtimeHandler.ts',
    ]);
  });
});
