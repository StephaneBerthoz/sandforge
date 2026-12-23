/**
 * What the `--json` of a seed's removal says of the API requests it sent its
 * target (`apiRequests.sent`): every request of the connection it reached
 * the target through, from the `sf` commands that loaded the org, as the
 * org counts them; none when it never reached the org.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';
import { MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({ alias })),
  makeConn: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(() => ({
    read: async (): Promise<ForgeTargetAutomation> => ({
      objectsRead: [],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 0,
    }),
  })),
}));

import { makeConn } from './sfSession.js';
import { removalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { startFirstCountAt } from '../src/core/precheck/orgKindLive.js';
import { main } from './sandforge-seed.js';

/** A fake id: the object's prefix and a counter, the length of a real one. */
const fakeId = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const ORG_ID = '00D000000000001AAA';
const A1 = fakeId('001', 1);
const A2 = fakeId('001', 2);

/** A seed ten minutes ago that wrote two accounts. */
function summary(): Record<string, unknown> {
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  return {
    tool: 'sandforge-seed',
    target: 'TGT',
    targetOrgId: ORG_ID,
    dryRun: false,
    seed: 1234,
    startedAt: new Date(Date.now() - 11 * 60_000).toISOString(),
    finishedAt: at,
    result: {
      templateId: 'cli-1',
      operationId: 'cli-run-1',
      status: 'success',
      objectResults: [
        {
          objectApiName: 'Account',
          recordsCreated: 2,
          recordsFailed: 0,
          createdIds: [A1, A2],
          errors: [],
        },
      ],
      totalRecordsCreated: 2,
      totalRecordsFailed: 0,
      duration: 900,
      timestamp: at,
    },
    elapsedMs: 1200,
  };
}

describe('sandforge-seed --remove --json, the requests it sent its target', () => {
  let dir: string;
  let file: string;
  let stdout: string;
  /** Each URL the connection's `request` was given. */
  let sentThrough: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-seed-removal-requests-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', join(dir, 'journal'));
    file = join(dir, 'seed.json');
    writeFileSync(file, JSON.stringify(summary()));
    const org = new MemoryRemovalOrg({});
    const at = new Date(Date.now() - 10 * 60_000).toISOString();
    org.add('Account', { Id: A1 }, at);
    org.add('Account', { Id: A2 }, at);
    vi.mocked(removalOrg).mockReturnValue(org);
    sentThrough = [];
    // The connection as the command line makes it of the org it loaded: its
    // first count starts at the three `sf` commands that loaded the org, and
    // each query goes through its `request`, as jsforce's does.
    vi.mocked(makeConn).mockImplementation(() => {
      const conn = {
        request: async (request: string | { url: string }) => {
          sentThrough.push(typeof request === 'string' ? request : request.url);
          return {};
        },
        query: async (soql: string) => {
          await conn.request({ url: `/query?q=${encodeURIComponent(soql)}` });
          return soql.startsWith('SELECT Id, IsSandbox')
            ? { records: [{ Id: ORG_ID, IsSandbox: false }] }
            : { records: [{ OrganizationType: 'Developer Edition' }] };
        },
      };
      startFirstCountAt(conn as unknown as Connection, 3);
      return conn as unknown as Connection;
    });
    stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('says every request it sent the target, the sf commands that loaded it among them, then none for a removal that never reached it', async () => {
    // Neither removal leaves a call or a job open: neither ends on exit 3.
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    await main(['node', 'sandforge-seed.ts', '--remove', file, '--target', 'TGT', '--json']);

    expect(sentThrough.length).toBeGreaterThan(0);
    expect(JSON.parse(stdout)).toMatchObject({
      action: 'remove',
      result: { status: 'success', planned: 2 },
      apiRequests: { sent: 3 + sentThrough.length },
    });

    // A second removal of the summary finds nothing left, and reaches no org.
    stdout = '';
    vi.mocked(makeConn).mockClear();
    await main(['node', 'sandforge-seed.ts', '--remove', file, '--target', 'TGT', '--json']);
    expect(makeConn).not.toHaveBeenCalled();
    expect(JSON.parse(stdout)).toMatchObject({
      result: { status: 'success', planned: 0 },
      apiRequests: { sent: 0 },
    });
    expect(exit).not.toHaveBeenCalled();
  });

  it.each([
    ['--preview', 'remove-preview'],
    ['--sweep-list', 'sweep-list'],
  ])('says them of %s too, which only reads', async (flag, action) => {
    // A listing the memory org cannot date ends on its exit 3, its JSON said.
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    await main([
      'node',
      'sandforge-seed.ts',
      '--remove',
      file,
      '--target',
      'TGT',
      flag,
      '--json',
    ]).catch((err: unknown) => expect(String(err)).toMatch(/exit 3$/));

    expect(sentThrough.length).toBeGreaterThan(0);
    expect(JSON.parse(stdout)).toMatchObject({
      action,
      apiRequests: { sent: 3 + sentThrough.length },
    });
  });
});
