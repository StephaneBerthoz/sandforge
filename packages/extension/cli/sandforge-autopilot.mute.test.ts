import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});
// What the target runs, as the reader Forge's clone command reads it with
// would answer it.
const readAutomation = vi.hoisted(() => vi.fn());
vi.mock('./sandforge-clone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({ read: readAutomation }),
}));

import type { ForgeTargetAutomation } from '@sandforge/shared';
import { loadOrg, makeConn } from './sfSession.js';
import { main } from './sandforge-autopilot';
import { ASSIGN_RIGHT_SOQL, NO_ASSIGN_RIGHT } from '../src/modules/forge/AutomationMuteLease.js';
import { countingConnection, largeOrg } from '../src/test/largeOrg';

/*
 * `--mute-automation` for a user the target lets assign no permission set,
 * through the mute's own reads: the plan of the lease, the org's type and
 * the right, answered as an org answers them, nothing of the mute stood in
 * for. Its refusal was proven of a real run alone; `--plan-only`, which
 * pipelines and environments read to tell whether a run would write, was
 * read in the code and tested nowhere.
 */

/** What the target runs on the leads: a flow its bypass keeps quiet, the bypass held by a set. */
const BYPASSED: ForgeTargetAutomation = {
  objectsRead: ['Lead'],
  objects: [
    {
      objectApiName: 'Lead',
      flows: [
        {
          apiName: 'Lead_Welcome',
          label: 'Lead welcome',
          timing: 'afterSave',
          startsOn: 'create',
          condition: 'read',
          permissions: [{ name: 'Bypass_Flow', bypass: true, held: false }],
        },
      ],
      triggers: [],
    },
  ],
  bypassGrants: [
    {
      permission: 'Bypass_Flow',
      permissionSets: [{ name: 'PS_Bypass', label: 'Bypass', grants: 1 }],
    },
  ],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 4,
};

/** The command line, after the script's own two words. */
const argv = (...rest: string[]) => [
  'node',
  'sandforge-autopilot.ts',
  '--source',
  'SRC',
  '--target',
  'TGT',
  '--object',
  'Lead',
  '--mute-automation',
  ...rest,
];

/**
 * A source and a target over the same large org, a sandbox with room to
 * spare whose user holds neither Assign Permission Sets nor Manage Users;
 * each write to the target in `events`, permission set assignments among
 * them, and each query of the right in `asked`.
 */
function orgs(events: string[], asked: string[]) {
  const org = largeOrg();
  const source = countingConnection(org);
  const target = countingConnection(org);
  const conn = {
    ...target.conn,
    query: async (soql: string) => {
      if (soql.includes('FROM Organization')) {
        return {
          records: [{ Id: '00D000000000001AAA', IsSandbox: true }],
          totalSize: 1,
          done: true,
        };
      }
      if (soql === ASSIGN_RIGHT_SOQL) {
        asked.push(soql);
        return {
          records: [{ PermissionsAssignPermissionSets: false, PermissionsManageUsers: false }],
          totalSize: 1,
          done: true,
        };
      }
      return target.conn.query(soql);
    },
    request: vi.fn(async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
    })),
    sobject: (name: string) => ({
      ...target.conn.sobject(name),
      create: vi.fn(async (records: unknown[]) => {
        events.push(`write ${name}`);
        return (Array.isArray(records) ? records : [records]).map((_, i) => ({
          id: `new-${i}`,
          success: true,
          errors: [],
        }));
      }),
    }),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source.conn : conn) as never,
  );
}

describe('sandforge-autopilot --mute-automation, for a user who cannot assign permission sets', () => {
  let out: string[];
  let err: string[];

  beforeEach(() => {
    out = [];
    err = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      err.push(String(chunk));
      return true;
    });
    readAutomation.mockReset();
    readAutomation.mockResolvedValue(BYPASSED);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('says with --plan-only that a real run would be refused under MUTE_NO_RIGHT, and assigns and writes nothing', async () => {
    const events: string[] = [];
    const asked: string[] = [];
    orgs(events, asked);

    await main(argv('--plan-only'));

    expect(asked).toEqual([ASSIGN_RIGHT_SOQL]);
    expect(out.join('')).toContain(
      `a real run would be refused (MUTE_NO_RIGHT): The target's automation cannot be muted: ${NO_ASSIGN_RIGHT}.`,
    );
    expect(events).toEqual([]);
  });

  it('names the code with --plan-only --json among the refusals a pipeline reads', async () => {
    const events: string[] = [];
    orgs(events, []);

    await main(argv('--plan-only', '--json'));

    const printed = JSON.parse(out.join('')) as {
      planOnly: boolean;
      writeGate: { refusals: string[]; refusalCodes: string[] };
    };
    expect(printed.planOnly).toBe(true);
    expect(printed.writeGate.refusalCodes).toContain('MUTE_NO_RIGHT');
    expect(
      printed.writeGate.refusals[printed.writeGate.refusalCodes.indexOf('MUTE_NO_RIGHT')],
    ).toContain(NO_ASSIGN_RIGHT);
    expect(events).toEqual([]);
  });

  it('refuses the real run under the same code before its first write', async () => {
    const events: string[] = [];
    orgs(events, []);

    await expect(main(argv('--json'))).rejects.toThrow(/^refused \(MUTE_NO_RIGHT\): /);

    expect(JSON.parse(out.join(''))).toMatchObject({
      tool: 'sandforge-autopilot',
      refused: { code: 'MUTE_NO_RIGHT' },
    });
    expect(events).toEqual([]);
  });
});
