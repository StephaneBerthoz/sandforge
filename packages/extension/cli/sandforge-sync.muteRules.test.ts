/**
 * The target's validation rules `sandforge-sync --dry-run --mute-automation`
 * lists, through the real orchestrator over a pair of fake orgs: those the
 * mute lifts are said lifted, and listed no more among those that may refuse
 * a record, as the rules a permission of the user lifts are.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation, SyncSimulationResult } from '@sandforge/shared';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  })),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({ read: async () => AUTOMATION }),
}));

import { makeConn } from './sfSession.js';
import { main } from './sandforge-sync.js';

/** A flow of the contacts its set's bypass keeps quiet, which grants a rule's bypass too. */
const AUTOMATION: ForgeTargetAutomation = {
  objectsRead: ['Contact'],
  objects: [
    {
      objectApiName: 'Contact',
      flows: [
        {
          apiName: 'Welcome',
          label: 'Welcome',
          timing: 'afterSave',
          startsOn: 'create',
          condition: 'read',
          permissions: [{ name: 'Skip_Flows', bypass: true, held: false }],
          messages: [],
        },
      ],
      triggers: [],
    },
  ],
  bypassGrants: [
    {
      permission: 'Skip_Flows',
      permissionSets: [
        {
          name: 'PS_Skip',
          label: 'Skip',
          grants: 2,
          customPermissions: ['Skip_Flows', 'Skip_Rules'],
        },
      ],
    },
  ],
  validationRuleBypasses: [
    { objectApiName: 'Contact', name: 'Email_Format', permissions: ['Skip_Rules'] },
  ],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 4,
};

/** The target's two rules on contacts, by id: the first one's holder of Skip_Rules is exempt. */
const RULES: ReadonlyArray<readonly [id: string, name: string, formula: string]> = [
  [
    '03d000000000001AAA',
    'Email_Format',
    'AND(NOT($Permission.Skip_Rules), NOT(CONTAINS(Email, "@")))',
  ],
  ['03d000000000002AAA', 'Email_Required', 'ISBLANK(Email)'],
];

const field = (name: string, type: string, over: Record<string, unknown> = {}) => ({
  name,
  type,
  createable: true,
  updateable: true,
  queryable: true,
  nillable: true,
  defaultedOnCreate: false,
  length: 80,
  referenceTo: [],
  picklistValues: [],
  ...over,
});

const DESCRIBED = {
  name: 'Contact',
  createable: true,
  updateable: true,
  recordTypeInfos: [],
  fields: [
    field('Id', 'id', { createable: false, updateable: false }),
    field('LastName', 'string'),
    field('Email', 'email'),
  ],
};

/** A source of one contact, and a sandbox whose user holds the custom permissions `held`. */
function orgs(held: readonly string[], write: () => void): void {
  const page = (records: unknown[]) => ({ records, totalSize: records.length, done: true });
  const conn = (side: 'source' | 'target') => ({
    version: '66.0',
    query: async (soql: string) => {
      if (soql.includes('FROM Organization')) {
        return page([{ Id: '00D000000000002AAA', IsSandbox: true }]);
      }
      if (soql.includes('FROM UserPermissionAccess')) {
        return page([{ PermissionsAssignPermissionSets: true }]);
      }
      if (soql.includes('FROM UserSetupEntityAccess')) {
        return page(held.map((DeveloperName) => ({ DeveloperName, NamespacePrefix: null })));
      }
      if (side === 'target') return page([]);
      if (/COUNT\(\)/.test(soql)) return { records: [], totalSize: 1, done: true };
      return page(
        soql.includes('FROM Contact')
          ? [{ Id: '003000000000001AAA', LastName: 'Doe', Email: 'doe@example.com' }]
          : [],
      );
    },
    queryMore: async () => page([]),
    sobject: () => ({ describe: async () => DESCRIBED, create: async () => write() }),
    describe: async () => DESCRIBED,
    tooling: {
      query: async (soql: string) =>
        page(
          soql.includes('FROM ValidationRule WHERE Active = true')
            ? RULES.map(([Id, ValidationName]) => ({
                Id,
                ValidationName,
                NamespacePrefix: null,
                ErrorDisplayField: null,
                ErrorMessage: `${ValidationName}.`,
                EntityDefinition: { QualifiedApiName: 'Contact' },
              }))
            : [],
        ),
      queryMore: async () => page([]),
    },
    request: async (request: string | { url: string; body?: string }) => {
      if (typeof request === 'string' || request.url !== '/tooling/composite') {
        return {
          DataStorageMB: { Max: 200, Remaining: 150 },
          DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
        };
      }
      const { compositeRequest } = JSON.parse(request.body ?? '{}') as {
        compositeRequest: Array<{ url: string; referenceId: string }>;
      };
      return {
        compositeResponse: compositeRequest.map(({ url, referenceId }) => {
          const rule = RULES.find(([id]) => url.includes(id));
          const Metadata = { errorConditionFormula: rule?.[2] };
          return {
            referenceId,
            httpStatusCode: 200,
            body: { Id: rule?.[0], Metadata, records: [{ Metadata }] },
          };
        }),
      };
    },
  });
  const source = conn('source');
  const target = conn('target');
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? source : target) as unknown as Connection,
  );
}

describe('sandforge-sync --dry-run --mute-automation, the validation rules it lists', () => {
  let out: string[];

  beforeEach(() => {
    out = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  /** What the command prints with these flags, into a target whose user holds `held`. */
  async function printed(flags: string[], held: string[] = []) {
    const write = vi.fn();
    orgs(held, write);
    await main([
      'node',
      'sandforge-sync.ts',
      '--source',
      'SRC',
      '--target',
      'TGT',
      '--object',
      'Contact',
      '--dry-run',
      '--json',
      ...flags,
    ]);
    expect(write).not.toHaveBeenCalled();
    const summary = JSON.parse(out.join('')) as {
      simulation: SyncSimulationResult;
      mutePlan?: { alsoLifts?: Array<{ name: string }> };
    };
    return {
      rules: summary.simulation.objects[0].validationRules?.map(({ name }) => name),
      lifted: summary.mutePlan?.alsoLifts?.map(({ name }) => name),
    };
  }

  it('leaves out the rule the mute lifts, which its plan names, and keeps the other', async () => {
    expect(await printed(['--mute-automation'])).toEqual({
      rules: ['Email_Required'],
      lifted: ['Email_Format'],
    });
  });

  it('lists both without the mute, and says what the user holds the permission of lifted, as before', async () => {
    expect((await printed([])).rules).toEqual(['Email_Format', 'Email_Required']);
    out.length = 0;
    expect((await printed([], ['Skip_Rules'])).rules).toEqual(['Email_Required']);
  });
});
