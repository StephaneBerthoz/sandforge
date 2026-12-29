import { homedir } from 'node:os';
import { join } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BaseMessage, SubjectSearchResult } from '@sandforge/shared';
import * as vscode from 'vscode';

// A window with a project open, whose save box the user closes: what is read
// here is the place it offered.
vi.mock('vscode', () => ({
  window: { showSaveDialog: vi.fn(async () => undefined) },
  workspace: {
    workspaceFolders: [{ uri: { scheme: 'file', fsPath: '/work/project' } }],
    getConfiguration: () => ({ get: () => undefined }),
    fs: { writeFile: vi.fn() },
  },
  Uri: {
    file: (fsPath: string) => ({ scheme: 'file', fsPath }),
    joinPath: (folder: { fsPath: string }, name: string) => ({
      scheme: 'file',
      fsPath: `${folder.fsPath}/${name}`,
    }),
  },
  l10n: { t: (text: string) => text },
}));
vi.mock('../../core/connection/ConnectionHelper.js', () => ({ getJsforceConnection: vi.fn() }));

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { PIIDetector } from '../../core/precheck/PIIDetector.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import { DataOpsCleanupHandler } from './DataOpsCleanupHandler.js';
import { DataOpsComplianceHandler } from './DataOpsComplianceHandler.js';
import { DataOpsHandler } from './DataOpsHandler.js';
import type { HandlerDeps } from './HandlerTypes.js';

/*
 * Where the exports that hold the records of an org open, each handler with
 * the save box it makes itself. In the project's folder, a backup of real
 * records is one commit away from its repository.
 */

const EMAIL = 'jane.doe@example.com';
const RECORD = {
  Id: '003000000000001AAA',
  Name: 'Jane Doe',
  Email: EMAIL,
  LastModifiedDate: '2020-01-01T08:00:00.000+0000',
};
const CONTACT = {
  name: 'Contact',
  label: 'Contact',
  queryable: true,
  updateable: true,
  deletable: true,
  fields: [
    { name: 'Id', label: 'Contact ID', type: 'id', filterable: true },
    { name: 'Name', label: 'Full Name', type: 'string', nameField: true, filterable: true },
    { name: 'Email', label: 'Email', type: 'email', filterable: true },
    { name: 'LastModifiedDate', label: 'Last Modified Date', type: 'datetime', filterable: true },
  ],
  childRelationships: [],
};

function depsOf(): HandlerDeps {
  const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
  configStore.initialize();
  let id = 0;
  return {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() },
    orgManager: { getOrg: vi.fn(() => ({ orgType: 'Sandbox', alias: 'dev' })) },
    orgRegistry: {},
    configStore,
    nextId: () => String(++id),
    infraServices: { productionGuard: new ProductionGuard(), piiDetector: new PIIDetector() },
  } as unknown as HandlerDeps;
}

const request = (type: string, payload: Record<string, unknown>) =>
  inboundRequest({ id: `req-${type}`, type, timestamp: Date.now(), payload });

/** The path the save box offered last. */
const offered = (): string | undefined =>
  vi.mocked(vscode.window.showSaveDialog).mock.calls.at(-1)?.[0]?.defaultUri?.fsPath;

describe('the save box of an export that holds records, a project open in the window', () => {
  beforeEach(() => {
    vi.mocked(vscode.window.showSaveDialog).mockClear();
    vi.mocked(getJsforceConnection).mockResolvedValue({
      describe: vi.fn(async () => CONTACT),
      describeGlobal: vi.fn(async () => ({ sobjects: [] })),
      query: vi.fn(async (soql: string) =>
        soql.startsWith('SELECT COUNT()')
          ? { totalSize: 1, records: [] }
          : { totalSize: 1, done: true, records: [RECORD] },
      ),
      limitInfo: {},
    } as never);
  });

  it('opens in the home folder for a backup', async () => {
    const deps = depsOf();
    deps.configStore.set('backup:op-1', {
      orgId: 'org-1',
      timestamp: '2026-01-01T00:00:00Z',
      totalRecords: 1,
      objects: [{ objectApiName: 'Contact', recordCount: 1 }],
    });
    deps.configStore.set('backup:op-1:Contact', [RECORD]);

    await new DataOpsHandler(deps).handle(
      request('backup:export', { orgId: 'org-1', operationId: 'op-1' }),
    );

    expect(offered()).toBe(join(homedir(), 'sandforge-backup-op-1.json'));
  });

  it('opens in the home folder for the records a cleanup names', async () => {
    await new DataOpsCleanupHandler(depsOf()).handle(
      request('dataops:cleanup:export', {
        orgId: 'org-1',
        objectApiName: 'Contact',
        recommendation: { kind: 'stale', days: 365 },
      }),
    );

    expect(offered()).toBe(join(homedir(), 'sandforge-cleanup-Contact-stale-365d.json'));
  });

  it("opens in the home folder for a person's records", async () => {
    const deps = depsOf();
    const handler = new DataOpsComplianceHandler(deps);
    await handler.handle(
      request('dataops:dsr:search', { orgId: 'org-1', objects: ['Contact'], email: EMAIL }),
    );
    const found = vi
      .mocked(deps.broker.postToWebview)
      .mock.calls.map(([message]) => message as BaseMessage & { payload: SubjectSearchResult })
      .find((message) => message.type === 'dataops:dsr:search:response');

    await handler.handle(
      request('dataops:dsr:export', { orgId: 'org-1', requestId: found?.payload.requestId }),
    );

    expect(offered()).toMatch(/\.json$/);
    expect(offered()).toBe(join(homedir(), offered()?.split(/[\\/]/).at(-1) ?? ''));
  });
});
