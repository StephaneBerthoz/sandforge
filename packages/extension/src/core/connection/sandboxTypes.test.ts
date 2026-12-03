import { describe, it, expect, vi } from 'vitest';
import type { SalesforceOrg } from '@sandforge/shared';
import { OrgSafetyTier } from '@sandforge/shared';
import { OrgManager } from './OrgManager';
import type { OrgRegistry } from './OrgRegistry';
import {
  SANDBOX_LIST_SOQL,
  sandboxTypesOf,
  sandboxTypesThrough,
  type SandboxTypeConnection,
} from './sandboxTypes';

/** A registered org, a sandbox of the production org below unless told otherwise. */
function org(overrides: Partial<SalesforceOrg> = {}): SalesforceOrg {
  return {
    id: 'entry-uat',
    alias: 'uat',
    username: 'admin@example.com.uat',
    instanceUrl: 'https://example--uat.sandbox.my.salesforce.com',
    orgId: '00Dxx0000000002',
    orgType: 'Sandbox',
    authMethod: 'sfdx_import',
    safetyTier: OrgSafetyTier.MEDIUM,
    appearance: { color: '#4a9eff', icon: 'cloud', position: 0 },
    metadata: { apiVersion: '62.0', edition: 'Enterprise Edition', features: [] },
    status: 'connected',
    lastConnected: '2026-12-01T08:00:00.000Z',
    tags: [],
    ...overrides,
  };
}

const PRODUCTION = org({
  id: 'entry-prod',
  alias: 'prod',
  username: 'admin@example.com',
  instanceUrl: 'https://example.my.salesforce.com',
  orgId: '00Dxx0000000001',
  orgType: 'Production',
  safetyTier: OrgSafetyTier.CRITICAL,
});

/** What an org answers: its `/limits`, and the sandboxes it lists, or why it does not. */
interface Answers {
  dataStorageMB?: number | Error;
  sandboxes?: Array<{ SandboxName: string; LicenseType: string }> | Error;
}

/** A connection that answers as told, and the requests sent through it. */
function connectionTo(answers: Answers): { connection: SandboxTypeConnection; sent: string[] } {
  const sent: string[] = [];
  const connection = {
    request: vi.fn(async (info: { url: string }) => {
      sent.push(info.url);
      if (answers.dataStorageMB instanceof Error) throw answers.dataStorageMB;
      return answers.dataStorageMB === undefined
        ? { DailyApiRequests: { Max: 15_000, Remaining: 14_000 } }
        : { DataStorageMB: { Max: answers.dataStorageMB, Remaining: 10 } };
    }),
    tooling: {
      query: vi.fn(async (soql: string) => {
        sent.push(soql);
        if (answers.sandboxes instanceof Error) throw answers.sandboxes;
        return { records: answers.sandboxes ?? [], done: true, totalSize: 0 };
      }),
    },
  } as unknown as SandboxTypeConnection;
  return { connection, sent };
}

/** The registry the readings are kept in: the org manager behind it, and what it was handed. */
function registryOf(orgs: SalesforceOrg[]) {
  const orgManager = new OrgManager();
  for (const each of orgs) orgManager.addOrg(each);
  const orgRegistry = {
    updateOrgMetadata: vi.fn((updated: SalesforceOrg) => orgManager.addOrg(updated)),
  } as unknown as OrgRegistry;
  const log = vi.fn();
  return { orgManager, orgRegistry, log };
}

describe('sandboxTypesThrough', () => {
  it('reads a sandbox kind from the sandbox list of its production org, by its name, and reads nothing of the sandbox', async () => {
    const sandbox = org();
    const deps = registryOf([PRODUCTION, sandbox]);
    const prod = connectionTo({ sandboxes: [{ SandboxName: 'UAT', LicenseType: 'FULL' }] });
    const uat = connectionTo({ dataStorageMB: 200 });

    await sandboxTypesThrough(
      [
        { org: PRODUCTION, connection: prod.connection },
        { org: sandbox, connection: uat.connection },
      ],
      deps,
    );

    expect(deps.orgManager.getOrg('entry-uat')).toMatchObject({
      sandboxType: 'Full',
      sandboxTypeFrom: 'license',
    });
    expect(prod.sent).toEqual([SANDBOX_LIST_SOQL]);
    expect(uat.sent).toEqual([]);
    expect(SANDBOX_LIST_SOQL).toMatch(
      /^SELECT SandboxName, LicenseType FROM SandboxInfo LIMIT \d+$/,
    );
  });

  it('deduces the kind from the data storage when no production org is connected', async () => {
    const cases: Array<[number, string]> = [
      [200, 'Developer'],
      [1024, 'DeveloperPro'],
      [5120, 'Partial'],
      [40_960, 'Full'],
    ];
    for (const [mb, kind] of cases) {
      const sandbox = org();
      const deps = registryOf([sandbox]);
      const uat = connectionTo({ dataStorageMB: mb });

      await sandboxTypesThrough([{ org: sandbox, connection: uat.connection }], deps);

      expect(deps.orgManager.getOrg('entry-uat'), `${mb} MB`).toMatchObject({
        sandboxType: kind,
        sandboxTypeFrom: 'storage',
      });
      expect(uat.sent).toEqual(['/limits']);
    }
  });

  it('deduces it from the storage when the production org does not list it, or cannot list', async () => {
    for (const answer of [
      [{ SandboxName: 'qa', LicenseType: 'DEVELOPER' }],
      [{ SandboxName: 'uat', LicenseType: 'SOMETHING_NEW' }],
      new Error("sObject type 'SandboxInfo' is not supported."),
    ]) {
      const sandbox = org();
      const deps = registryOf([PRODUCTION, sandbox]);

      await sandboxTypesThrough(
        [
          { org: PRODUCTION, connection: connectionTo({ sandboxes: answer }).connection },
          { org: sandbox, connection: connectionTo({ dataStorageMB: 5120 }).connection },
        ],
        deps,
      );

      expect(deps.orgManager.getOrg('entry-uat')).toMatchObject({
        sandboxType: 'Partial',
        sandboxTypeFrom: 'storage',
      });
    }
  });

  it('says in the log why a production org did not tell, and what each sandbox was read as', async () => {
    const sandbox = org();
    const deps = registryOf([PRODUCTION, sandbox]);

    await sandboxTypesThrough(
      [
        {
          org: PRODUCTION,
          connection: connectionTo({ sandboxes: new Error('INSUFFICIENT_ACCESS') }).connection,
        },
        { org: sandbox, connection: connectionTo({ dataStorageMB: 1024 }).connection },
      ],
      deps,
    );

    const lines = deps.log.mock.calls.map((call) => String(call[0]));
    expect(lines).toContain(
      '[sandbox-type] prod did not list its sandboxes (INSUFFICIENT_ACCESS): their data storage tells their kind',
    );
    expect(lines).toContain('[sandbox-type] uat: DeveloperPro, by its data storage (1024 MB)');
  });

  it('asks no production org none of the sandboxes can be a sandbox of', async () => {
    const other = org({
      id: 'entry-other',
      alias: 'other',
      username: 'admin@another.example',
      instanceUrl: 'https://another.my.salesforce.com',
      orgType: 'Production',
    });
    const sandbox = org();
    const deps = registryOf([other, sandbox]);
    const asked = connectionTo({ sandboxes: [{ SandboxName: 'uat', LicenseType: 'FULL' }] });

    await sandboxTypesThrough(
      [
        { org: other, connection: asked.connection },
        { org: sandbox, connection: connectionTo({ dataStorageMB: 200 }).connection },
      ],
      deps,
    );

    expect(asked.sent).toEqual([]);
    expect(deps.orgManager.getOrg('entry-uat')?.sandboxTypeFrom).toBe('storage');
  });

  it('reads nothing of a scratch org, a Developer Edition org or a production org alone', async () => {
    const scratch = org({ id: 'entry-scratch', orgType: 'Scratch' });
    const developer = org({
      id: 'entry-de',
      orgType: 'Production',
      metadata: { apiVersion: '62.0', edition: 'Developer Edition', features: [] },
    });
    const deps = registryOf([scratch, developer, PRODUCTION]);
    const connections = [scratch, developer, PRODUCTION].map((each) => ({
      org: each,
      ...connectionTo({ dataStorageMB: 500, sandboxes: [] }),
    }));

    await sandboxTypesThrough(connections, deps);

    expect(connections.flatMap((each) => each.sent)).toEqual([]);
    expect(deps.orgRegistry.updateOrgMetadata).not.toHaveBeenCalled();
  });

  it('keeps the kind its production org listed against the same kind deduced since', async () => {
    const sandbox = org({ sandboxType: 'Full', sandboxTypeFrom: 'license' });
    const deps = registryOf([sandbox]);

    await sandboxTypesThrough(
      [{ org: sandbox, connection: connectionTo({ dataStorageMB: 40_960 }).connection }],
      deps,
    );

    expect(deps.orgRegistry.updateOrgMetadata).not.toHaveBeenCalled();
    expect(deps.orgManager.getOrg('entry-uat')?.sandboxTypeFrom).toBe('license');
  });

  it('takes a storage of another kind over what was listed: the sandbox changed since', async () => {
    const sandbox = org({ sandboxType: 'Full', sandboxTypeFrom: 'license' });
    const deps = registryOf([sandbox]);

    await sandboxTypesThrough(
      [{ org: sandbox, connection: connectionTo({ dataStorageMB: 200 }).connection }],
      deps,
    );

    expect(deps.orgManager.getOrg('entry-uat')).toMatchObject({
      sandboxType: 'Developer',
      sandboxTypeFrom: 'storage',
    });
  });

  it('keeps what was known when nothing tells the kind, and writes nothing', async () => {
    for (const dataStorageMB of [new Error('socket hang up'), undefined]) {
      const sandbox = org({ sandboxType: 'Partial', sandboxTypeFrom: 'storage' });
      const deps = registryOf([sandbox]);

      await sandboxTypesThrough(
        [{ org: sandbox, connection: connectionTo({ dataStorageMB }).connection }],
        deps,
      );

      expect(deps.orgRegistry.updateOrgMetadata).not.toHaveBeenCalled();
      expect(deps.orgManager.getOrg('entry-uat')?.sandboxType).toBe('Partial');
    }
  });

  it('keeps every other field of the entry as the registry holds it now', async () => {
    const sandbox = org();
    const deps = registryOf([sandbox]);
    // Edited while the storage was read: the alias, tags and Staging mark stay.
    deps.orgManager.addOrg({ ...sandbox, alias: 'UAT team', tags: ['UAT'], staging: true });

    await sandboxTypesThrough(
      [{ org: sandbox, connection: connectionTo({ dataStorageMB: 40_960 }).connection }],
      deps,
    );

    expect(deps.orgManager.getOrg('entry-uat')).toMatchObject({
      alias: 'UAT team',
      tags: ['UAT'],
      staging: true,
      sandboxType: 'Full',
    });
  });
});

describe('sandboxTypesOf', () => {
  it('opens the sandboxes named and the production orgs they may belong to, and reads them', async () => {
    const sandbox = org();
    const elsewhere = org({
      id: 'entry-other',
      alias: 'other',
      username: 'admin@another.example',
      instanceUrl: 'https://another.my.salesforce.com',
      orgType: 'Production',
    });
    const deps = registryOf([PRODUCTION, elsewhere, sandbox]);
    const connections: Record<string, SandboxTypeConnection> = {
      'entry-prod': connectionTo({ sandboxes: [{ SandboxName: 'uat', LicenseType: 'PARTIAL' }] })
        .connection,
      'entry-uat': connectionTo({ dataStorageMB: 200 }).connection,
    };
    const connect = vi.fn(async (orgId: string) => connections[orgId]);

    await sandboxTypesOf(['entry-uat'], { ...deps, connect });

    expect(connect.mock.calls.map((call) => call[0]).sort()).toEqual(['entry-prod', 'entry-uat']);
    expect(deps.orgManager.getOrg('entry-uat')).toMatchObject({
      sandboxType: 'Partial',
      sandboxTypeFrom: 'license',
    });
  });

  it('opens nothing when none of the orgs named is a connected sandbox', async () => {
    const deps = registryOf([
      PRODUCTION,
      org({ id: 'entry-expired', status: 'expired' }),
      org({ id: 'entry-scratch', orgType: 'Scratch' }),
    ]);
    const connect = vi.fn();

    await sandboxTypesOf(['entry-prod', 'entry-expired', 'entry-scratch', 'entry-gone'], {
      ...deps,
      connect,
    });

    expect(connect).not.toHaveBeenCalled();
  });

  it('never throws: an org it cannot reach is logged, and the others are read', async () => {
    const sandbox = org();
    const deps = registryOf([PRODUCTION, sandbox]);
    const connect = vi.fn(async (orgId: string) => {
      if (orgId === 'entry-prod') throw new Error('ORG_AUTH_EXPIRED: renew it');
      return connectionTo({ dataStorageMB: 200 }).connection;
    });

    await expect(sandboxTypesOf(['entry-uat'], { ...deps, connect })).resolves.toBeUndefined();

    expect(deps.orgManager.getOrg('entry-uat')?.sandboxType).toBe('Developer');
    expect(deps.log.mock.calls.map((call) => String(call[0]))).toContain(
      '[sandbox-type] prod not reached (ORG_AUTH_EXPIRED: renew it)',
    );
  });
});
