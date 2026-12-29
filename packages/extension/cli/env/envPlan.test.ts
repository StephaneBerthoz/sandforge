import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  RECOVERED_FINGERPRINT,
  type EnvActionKind,
  type EnvPlan,
  type EnvState,
} from '@sandforge/shared';

vi.mock('../../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../sfSession.js', () => ({ loadOrg: vi.fn(), makeConn: vi.fn() }));
vi.mock('../sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('../sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(),
}));
vi.mock('../../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));

import { EnvWorld, dryRunsIn, previewsIn } from '../testing/envWorld.js';
import { applyPlan, type EnvStepDeps } from './envApply.js';
import { readEnvFile, type EnvFileResolved } from './envFile.js';
import {
  classifyResources,
  dependencyOrder,
  destructionPlan,
  envPlan,
  planAnswer,
  planChanges,
  planRefusals,
  planDrifts,
  planLines,
  RECOVERED_WHY,
  refusalsOfAnswer,
  refusedJson,
  removalOrder,
  type EnvBudget,
  type EnvDryRun,
  type EnvPlanInput,
  type EnvRefreshed,
  type EnvRunPreview,
} from './envPlan.js';
import { newEnvState, openEnvStore, runStarted, stepEnded, type EnvStore } from './envState.js';
import type { SeedDryRunAnswer } from './kinds/seed.js';

/*
 * The plan, on the memory org: every action a plan gives, each from what the
 * seed itself prints — its dry run, and the preview of each run's removal —
 * after an apply wrote the records there and the org changed as each case
 * says. The plan is a pure function of what it is given: what is read here
 * through the seed is what the command line reads through it.
 */

const ORG_ID = '00D000000000009AAA';
const OTHER_USER = '005000000000009AAA';
const T0 = Date.parse('2026-10-25T09:00:00.000Z');

/** Accounts, then contacts drawn from them: two resources, one depending on the other. */
function document(over: { accounts?: number; contacts?: false; checkpoint?: unknown } = {}) {
  return {
    version: 1,
    name: 'case-flow',
    ...(over.checkpoint !== undefined ? { checkpoint: over.checkpoint } : {}),
    resources: {
      accounts: {
        kind: 'seed',
        seed: 1,
        objects: [
          {
            object: 'Account',
            count: over.accounts ?? 2,
            fields: [
              {
                fieldApiName: 'Name',
                ruleType: 'static',
                config: { staticValue: 'SFENV account' },
              },
            ],
          },
        ],
      },
      ...(over.contacts === false
        ? {}
        : {
            contacts: {
              kind: 'seed',
              seed: 2,
              dependsOn: ['accounts'],
              objects: [
                {
                  object: 'Contact',
                  count: 2,
                  fields: [
                    {
                      fieldApiName: 'LastName',
                      ruleType: 'static',
                      config: { staticValue: 'SFENV contact' },
                    },
                  ],
                },
              ],
              relations: [
                {
                  lookup: 'Contact.AccountId',
                  parents: {
                    object: 'Account',
                    existing: { where: "Name = 'SFENV account'", limit: 2 },
                  },
                  distribution: { mode: 'perParent', count: 1 },
                },
              ],
            },
          }),
    },
  };
}

let dir: string;
let journalDir: string;
let fileFolder: string;
let journalBefore: string | undefined;
let world: EnvWorld;
let store: EnvStore;

/** A Developer Edition's day, as `/limits` said it: what the plan's gates are held to. */
const BUDGET: EnvBudget = {
  apiRequests: { remaining: 14_000, max: 15_000 },
  storage: { remainingMB: 5, maxMB: 5 },
  emails: { SingleEmail: { remaining: 15, max: 15 } },
};

const ORG = { organizationId: ORG_ID, kind: 'developer' as const, alias: 'TGT' };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  dir = mkdtempSync(join(tmpdir(), 'sandforge-env-plan-'));
  journalDir = join(dir, 'journal');
  fileFolder = join(dir, 'project');
  mkdirSync(join(fileFolder, '.git'), { recursive: true });
  journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  process.env['SANDFORGE_JOURNAL_DIR'] = journalDir;
  // Each script runs half a minute after the one before, by the org's clock:
  // what an apply wrote is dated before anything a case changes after it, past
  // the ten seconds of leeway a removal gives a run's end.
  world = new EnvWorld({
    organizationId: ORG_ID,
    sandbox: false,
    edition: 'Developer Edition',
    tick: () => vi.setSystemTime(Date.now() + 30_000),
  });
  const opened = openEnvStore({ journalDir, fileFolder });
  if (!('store' in opened)) throw new Error(opened.refusal);
  store = opened.store;
});

afterEach(() => {
  process.env['SANDFORGE_JOURNAL_DIR'] = journalBefore;
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function resolvedOf(doc: unknown): EnvFileResolved {
  const read = readEnvFile(doc, fileFolder, {});
  if ('refusals' in read) throw new Error(JSON.stringify(read.refusals));
  return read.resolved;
}

const place = () => ({ store, journalDir, dir, alias: 'TGT' });

/** Each named resource dry-run through the seed, as the command line does. */
const dryRunsOf = (
  resolved: EnvFileResolved,
  names: readonly string[],
): Promise<Record<string, EnvDryRun>> => dryRunsIn(world, place(), resolved, names);

/** Each run of each resource the state holds, previewed through the seed. */
const previewsOf = (state: EnvState | undefined): Promise<Record<string, EnvRunPreview[]>> =>
  previewsIn(world, place(), state);

/** The whole plan, read as the command line reads it. */
async function planOf(
  resolved: EnvFileResolved,
  state: EnvState | undefined,
  over: Partial<EnvPlanInput> = {},
): Promise<EnvPlan> {
  const previews = over.previews ?? (await previewsOf(state));
  const drafts = classifyResources({ resolved, state, previews, ...over });
  const dryRuns =
    over.dryRuns ??
    (await dryRunsOf(
      resolved,
      drafts.filter((d) => d.action === 'create' || d.action === 'replace').map((d) => d.resource),
    ));
  return envPlan({ resolved, org: ORG, state, previews, dryRuns, budget: BUDGET, ...over });
}

const deps = (): EnvStepDeps => ({
  runner: world.runner,
  store,
  locksDir: join(dir, 'locks'),
  journalDir,
  orgNow: async () => new Date().toISOString(),
  say: () => undefined,
  sandforgeVersion: '1.68.0',
  onStop: () => () => undefined,
});

/** The file applied to the memory org, as an apply does it: the state it left. */
async function applied(resolved: EnvFileResolved = resolvedOf(document())): Promise<EnvState> {
  const plan = await planOf(resolved, undefined);
  const dryRuns = await dryRunsOf(resolved, ['accounts', 'contacts']);
  const outcome = await applyPlan(deps(), {
    plan,
    resolved,
    target: { alias: 'TGT', organizationId: ORG_ID, kind: 'developer', username: 'u' },
    state: undefined,
    dryRuns,
    acceptAutomation: false,
  });
  if (outcome.exitCode !== 0) throw new Error(JSON.stringify(outcome.result));
  const state = await store.read(ORG_ID, 'case-flow');
  if (state === undefined) throw new Error('no state');
  return state;
}

/** The state with a resource's status set, as a step that ended so would leave it. */
async function withStatus(
  state: EnvState,
  resource: string,
  status: EnvState['resources'][string]['status'],
): Promise<EnvState> {
  return store.update(state, (s) => stepEnded(s, { resource, status }));
}

type Expected = Array<[resource: string, action: EnvActionKind, why: string | RegExp]>;

/** What a plan says of each resource: its action, and why. */
function actionsOf(plan: EnvPlan): Array<[string, EnvActionKind, string]> {
  return plan.actions.map((action) => [
    action.resource,
    action.action,
    `${action.why}${action.refusal !== undefined ? ` | ${action.refusal}` : ''}`,
  ]);
}

function expectActions(plan: EnvPlan, expected: Expected): void {
  expect(plan.actions.map((a) => [a.resource, a.action])).toEqual(
    expected.map(([resource, action]) => [resource, action]),
  );
  for (const [index, [, , why]] of expected.entries()) {
    const said = actionsOf(plan)[index]?.[2] ?? '';
    if (typeof why === 'string') expect(said).toContain(why);
    else expect(said).toMatch(why);
  }
}

/** A dry run's answer with the emails it counts set to `emails` for SingleEmail. */
function sending(answer: SeedDryRunAnswer, emails: number): SeedDryRunAnswer {
  return {
    ...answer,
    emails: {
      checks: [{ limit: 'SingleEmail', emails, verdict: 'fits', remaining: 15, max: 15 }],
    },
  };
}

/** One case of the table: the org and the state as it arranges them, and what the plan says. */
interface PlanCase {
  name: string;
  arrange: () => Promise<{
    resolved: EnvFileResolved;
    state?: EnvState;
    over?: Partial<EnvPlanInput>;
  }>;
  expected: Expected;
}

const CASES: PlanCase[] = [
  {
    name: 'creates what the state holds none of',
    arrange: async () => ({ resolved: resolvedOf(document()) }),
    expected: [
      ['accounts', 'create', 'not applied to this org yet'],
      ['contacts', 'create', 'not applied to this org yet'],
    ],
  },
  {
    name: 'keeps what the org holds as written, from the same fingerprint',
    arrange: async () => ({ resolved: resolvedOf(document()), state: await applied() }),
    expected: [
      ['accounts', 'keep', 'applied, and the org holds its 2 record(s) as written'],
      ['contacts', 'keep', 'applied, and the org holds its 2 record(s) as written'],
    ],
  },
  {
    name: 'replaces what the file changed, and what depends on it',
    arrange: async () => {
      const state = await applied();
      return { resolved: resolvedOf(document({ accounts: 3 })), state };
    },
    expected: [
      ['accounts', 'replace', 'replaced: what it writes changed in the file since it was applied'],
      ['contacts', 'replace', 'the resources it depends on run again, with new records: accounts'],
    ],
  },
  {
    name: 'replaces a resource whose run was stopped part way, from its run file',
    arrange: async () => {
      const state = await withStatus(await applied(), 'contacts', 'applying');
      return { resolved: resolvedOf(document()), state };
    },
    expected: [
      ['accounts', 'keep', 'as written'],
      ['contacts', 'replace', 'its last run was stopped part way'],
    ],
  },
  {
    name: 'replaces a resource whose last run was partial, or failed',
    arrange: async () => {
      let state = await withStatus(await applied(), 'accounts', 'partial');
      state = await withStatus(state, 'contacts', 'failed');
      return { resolved: resolvedOf(document()), state };
    },
    expected: [
      ['accounts', 'replace', 'its last run was partial'],
      ['contacts', 'replace', /its last run failed; the resources it depends on run again/],
    ],
  },
  {
    name: 'replaces what --replace names, and leaves the rest',
    arrange: async () => ({
      resolved: resolvedOf(document()),
      state: await applied(),
      over: { replace: ['contacts'] },
    }),
    expected: [
      ['accounts', 'keep', 'as written'],
      ['contacts', 'replace', 'replaced: --replace asks it'],
    ],
  },
  {
    name: 'calls drifted a resource whose records are gone since, and leaves it',
    arrange: async () => {
      const state = await applied();
      const [contact] = world.records('Contact');
      world.org.trash('Contact', String(contact?.['Id']), OTHER_USER);
      return { resolved: resolvedOf(document()), state };
    },
    expected: [
      ['accounts', 'keep', 'as written'],
      [
        'contacts',
        'drifted',
        /its records changed since it was applied: Contact 1 gone.*--replace contacts or --replace-drifted replaces it/,
      ],
    ],
  },
  {
    name: 'calls drifted a resource whose records someone changed since, naming who',
    arrange: async () => {
      const state = await applied();
      const [account] = world.records('Account');
      world.org.edit('Account', String(account?.['Id']), { Name: 'Renamed' }, OTHER_USER);
      return { resolved: resolvedOf(document()), state };
    },
    expected: [
      ['accounts', 'drifted', `Account 1 changed (last changed by ${OTHER_USER} 1)`],
      ['contacts', 'keep', 'as written'],
    ],
  },
  {
    name: 'replaces a drifted resource when --replace-drifted asks, and what depends on it',
    arrange: async () => {
      const state = await applied();
      const [account] = world.records('Account');
      world.org.edit('Account', String(account?.['Id']), { Name: 'Renamed' }, OTHER_USER);
      return { resolved: resolvedOf(document()), state, over: { replaceDrifted: true } };
    },
    expected: [
      ['accounts', 'replace', 'its records drifted (Account 1 changed'],
      ['contacts', 'replace', 'the resources it depends on run again'],
    ],
  },
  {
    name: 'deletes what the state holds and the file no longer names, listed first',
    arrange: async () => ({
      resolved: resolvedOf(document({ contacts: false })),
      state: await applied(),
    }),
    expected: [
      ['contacts', 'delete', 'in the state, gone from the file: its records are taken back'],
      ['accounts', 'keep', 'as written'],
    ],
  },
  {
    name: 'creates again what a destroy took back',
    arrange: async () => {
      let state = await withStatus(await applied(), 'contacts', 'destroyed');
      state = await withStatus(state, 'accounts', 'destroyed');
      return { resolved: resolvedOf(document()), state };
    },
    expected: [
      ['accounts', 'create', 'taken back by an earlier destroy: applied again'],
      ['contacts', 'create', 'taken back by an earlier destroy: applied again'],
    ],
  },
  {
    name: 'blocks a replace whose removal a preview says would be refused now',
    arrange: async () => {
      const state = await applied();
      const previews = await previewsOf(state);
      const run = previews['accounts']?.[0];
      if (run === undefined || !('preview' in run)) throw new Error('no preview');
      run.preview.refusals.push('TGT runs a flow as accounts are deleted: --accept-automation.');
      return {
        resolved: resolvedOf(document({ accounts: 3 })),
        state,
        over: { previews },
      };
    },
    expected: [
      [
        'accounts',
        'blocked',
        'a removal of its runs would be refused now: TGT runs a flow as accounts are deleted',
      ],
      ['contacts', 'replace', 'the resources it depends on run again'],
    ],
  },
  {
    name: 'blocks a resource its own dry run says a real run would be refused for',
    arrange: async () => {
      const resolved = resolvedOf(document());
      world = new EnvWorld({
        organizationId: ORG_ID,
        limits: { DataStorageMB: { Max: 5, Remaining: 0 } },
      });
      return { resolved };
    },
    expected: [
      ['accounts', 'blocked', /its own dry run says a real run would be refused: .*data storage/],
      ['contacts', 'blocked', /its own dry run says a real run would be refused/],
    ],
  },
  {
    name: 'blocks every write when the API requests summed pass what the org has left, each alone fitting',
    arrange: async () => ({
      resolved: resolvedOf(document()),
      // Each seed takes its call and the reads it sends as it writes, the
      // limits from its gate on among them, and the read of what the org did
      // after it: 10 + 30 for the accounts, 11 + 30 for the contacts, which
      // read their accounts too.
      over: { budget: { ...BUDGET, apiRequests: { remaining: 12, max: 15_000 } } },
    }),
    expected: [
      ['accounts', 'blocked', /take about 79 API requests, and TGT has 12 left today/],
      ['contacts', 'blocked', /take about 79 API requests/],
    ],
  },
  {
    name: 'blocks every write when the storage summed passes what the org has left, each alone fitting',
    arrange: async () => ({
      resolved: resolvedOf(document()),
      // 6 KB left past the half MB its rounding may hide: each resource's
      // 4 KB fits, the two do not, as the gate of the second would refuse it.
      over: { budget: { ...BUDGET, storage: { remainingMB: 0.5 + 6 / 1024, maxMB: 5 } } },
    }),
    expected: [
      [
        'accounts',
        'blocked',
        /take about 0\.01 MB of data storage, and TGT has 0\.51 MB left \(up to 0\.5 MB of it may be taken already: Salesforce says it to the MB\): the org would refuse/,
      ],
      ['contacts', 'blocked', /of data storage/],
    ],
  },
  {
    name: 'blocks every write when the emails summed pass the day’s, each alone fitting',
    arrange: async () => {
      const resolved = resolvedOf(document());
      const dry = await dryRunsOf(resolved, ['accounts', 'contacts']);
      const dryRuns = Object.fromEntries(
        Object.entries(dry).map(([name, run]) => [
          name,
          'answer' in run && run.answer.tool === 'sandforge-seed'
            ? { answer: sending(run.answer, 10) }
            : run,
        ]),
      );
      return { resolved, over: { dryRuns } };
    },
    expected: [
      ['accounts', 'blocked', /make TGT send 20 SingleEmail emails, and it has 15 left today/],
      ['contacts', 'blocked', /SingleEmail/],
    ],
  },
];

describe('the plan, on the memory org', () => {
  // One test per row of the table, each named in full.
  for (const { name, arrange, expected } of CASES) {
    it(name, async () => {
      const { resolved, state, over } = await arrange();

      const plan = await planOf(resolved, state, over);

      expectActions(plan, expected);
      expect(plan.totals[expected[0]?.[1] ?? 'keep']).toBeGreaterThan(0);
    });
  }

  it('says a resource replaced because what it depends on runs again changed nothing of its own in the file', async () => {
    // A fingerprint is chained through what it depends on: the contacts read
    // "what it writes changed in the file" when only the accounts' count had.
    const state = await applied();
    const plan = await planOf(resolvedOf(document({ accounts: 3 })), state);
    const contacts = plan.actions.find((action) => action.resource === 'contacts');

    expect(contacts?.action).toBe('replace');
    expect(contacts?.why).toContain(
      'the resources it depends on run again, with new records: accounts',
    );
    expect(contacts?.why).not.toContain('what it writes changed in the file');

    // Its own count changed as well: both are said.
    const both = document({ accounts: 3 }) as {
      resources: { contacts: { objects: Array<{ count: number }> } };
    };
    const firstObject = both.resources.contacts.objects[0];
    if (firstObject) firstObject.count = 3;
    const again = await planOf(resolvedOf(both), state);
    const changed = again.actions.find((action) => action.resource === 'contacts');
    expect(changed?.why).toContain('what it writes changed in the file since it was applied');
    expect(changed?.why).toContain('the resources it depends on run again');
  });

  it('says how the last run of the former kind ended of a resource given another kind, never what a run of the new one would do with it', async () => {
    const state = await applied(resolvedOf(document({ contacts: false })));
    const resolved = resolvedOf({
      version: 1,
      name: 'case-flow',
      resources: { accounts: { kind: 'users', users: [{ username: 'jane.qa@acme.com' }] } },
    });

    const drafts = classifyResources({
      resolved,
      state: await withStatus(state, 'accounts', 'partial'),
      previews: await previewsOf(state),
    });

    // "its last run was partial: the org refused changes to its users", of a seed.
    expect(drafts[0]?.why).toContain('; its last run was partial; its kind changed from seed');
  });

  it('says of a seed turned into a clone that the file changed, never what a clone it never was cloned', async () => {
    const state = await applied(resolvedOf(document({ contacts: false })));
    const resolved = resolvedOf({
      version: 1,
      name: 'case-flow',
      orgs: { uat: { alias: 'SRC' } },
      resources: {
        accounts: {
          kind: 'forge',
          source: 'uat',
          records: { object: 'Account', where: 'Id != null', limit: 5 },
        },
      },
    });

    const drafts = classifyResources({ resolved, state, previews: await previewsOf(state) });

    expect(drafts[0]?.why).toContain(
      'replaced: what it writes changed in the file since it was applied; its kind changed from ' +
        'seed to forge',
    );
  });

  it('replaces a resource state recover rebuilt, saying so, and never as a change in the file; one applied from the same file stays kept', async () => {
    const state = await applied();
    // Control: the state as the apply left it, every resource kept.
    const kept = await planOf(resolvedOf(document()), state);
    expect(kept.actions.map((a) => a.action)).toEqual(['keep', 'keep']);

    const rebuilt: EnvState = {
      ...state,
      resources: Object.fromEntries(
        Object.entries(state.resources).map(([name, resource]) => [
          name,
          { ...resource, fingerprint: RECOVERED_FINGERPRINT, recovered: true as const },
        ]),
      ),
    };
    const plan = await planOf(resolvedOf(document()), rebuilt);
    expectActions(plan, [
      ['accounts', 'replace', `replaced: ${RECOVERED_WHY}`],
      ['contacts', 'replace', RECOVERED_WHY],
    ]);
    for (const action of plan.actions) {
      expect(action.why).not.toContain('what it writes changed in the file');
    }
    // The mark alone moves it: a recovered resource whose fingerprint happens to be the file's.
    const marked: EnvState = {
      ...state,
      resources: {
        ...state.resources,
        accounts: { ...state.resources['accounts']!, recovered: true },
      },
    };
    const markedPlan = await planOf(resolvedOf(document()), marked);
    expect(markedPlan.actions.find((a) => a.resource === 'accounts')?.why).toBe(
      `replaced: ${RECOVERED_WHY}`,
    );
  });

  it('counts per object what a create would write, what the org holds of a kept resource, and the gates', async () => {
    const created = await planOf(resolvedOf(document()), undefined);
    expect(created.actions[0]).toMatchObject({
      objects: [{ object: 'Account', wouldCreate: 2 }],
      gates: { apiRequests: 1 + (1 + 1 + 1 + 3) + 2 + 30, storageBytes: 4_096, emails: [] },
    });
    // The contacts draw their accounts from what the accounts resource writes
    // first: their dry run, which read the org before, counted none of them,
    // and the plan said "Contact 0 to write" of a run that writes two. The
    // file's count stands in, as the most the run writes.
    expect(created.actions[1]).toMatchObject({
      objects: [{ object: 'Contact', wouldCreate: 2, atMost: true }],
      why:
        'not applied to this org yet; its dry run read the org before accounts writes: what it ' +
        'draws from those records is counted at most as the file gives it',
    });
    expect(created.gates).toEqual({
      apiRequests: {
        // 9 for the accounts, 10 for the contacts, which read their accounts
        // too, and 30 each for the read of what the org did after the run.
        estimate: 79,
        leftToday: 14_000,
        partial: true,
        notCounted: ['what contacts draws from the records accounts writes first'],
      },
      storage: {
        bytes: 8_192,
        // The half MB the rounding of its limits may hide is off.
        left: 4.5 * 1_048_576,
        said: { remainingMB: 5, maxMB: 5 },
      },
      emails: [],
    });
    expect(created.refusal).toBeUndefined();

    const kept = await planOf(resolvedOf(document()), await applied());
    expect(kept.actions[1]).toMatchObject({
      objects: [{ object: 'Contact', present: 2, gone: 0, changed: 0 }],
    });
    expect(kept.state).toEqual({ found: true, serial: expect.any(Number) });
    expect(planChanges(kept)).toBe(false);
    expect(planDrifts(kept)).toBe(false);
  });

  /** The plan of a file, then its apply: what each resource's run created, object by object. */
  async function plannedThenWritten(doc: unknown) {
    const resolved = resolvedOf(doc);
    const plan = await planOf(resolved, undefined);
    const outcome = await applyPlan(deps(), {
      plan,
      resolved,
      target: { alias: 'TGT', organizationId: ORG_ID, kind: 'developer', username: 'u' },
      state: undefined,
      dryRuns: await dryRunsOf(
        resolved,
        resolved.resources.map((resource) => resource.name),
      ),
      acceptAutomation: false,
    });
    const written = (resource: string) =>
      outcome.result.steps
        .find((step) => step.resource === resource && step.phase === 'run')
        ?.objects.map((object) => [object.object, object.created]);
    return { plan, outcome, written };
  }

  it('counts by its dry run what a resource writes under its own records, though it runs after what it depends on', async () => {
    // A resource that depends on another running first had every object
    // counted as the file gave it: six contacts said, of which the seed
    // writes two, one under each of the two accounts the resource writes.
    const doc = document({ contacts: false }) as { resources: Record<string, unknown> };
    const named = (field: string) => [
      { fieldApiName: field, ruleType: 'static', config: { staticValue: 'SFENV family' } },
    ];
    doc.resources['family'] = {
      kind: 'seed',
      seed: 3,
      dependsOn: ['accounts'],
      objects: [
        { object: 'Account', count: 2, fields: named('Name') },
        { object: 'Contact', count: 6, fields: named('LastName') },
      ],
      relations: [
        {
          lookup: 'Contact.AccountId',
          parents: { object: 'Account' },
          distribution: { mode: 'perParent', count: 1 },
        },
      ],
    };

    const { plan, outcome, written } = await plannedThenWritten(doc);

    const family = plan.actions.find((action) => action.resource === 'family');
    expect(family?.objects).toEqual([
      { object: 'Account', wouldCreate: 2 },
      { object: 'Contact', wouldCreate: 2 },
    ]);
    expect(family?.why).toBe('not applied to this org yet');
    expect(outcome.exitCode).toBe(0);
    expect(written('family')).toEqual([
      ['Account', 2],
      ['Contact', 2],
    ]);
  });

  it('counts at most as the file gives them the records a resource draws from what runs before it, and says so', async () => {
    // Six contacts, one per account, drawn from the two accounts the other
    // resource writes first: the plan said "Contact 6 to write" of a run that
    // wrote two. What the dry run could not read, the plan cannot count: the
    // file's count is the most the run writes.
    const doc = document() as {
      resources: { contacts: { objects: Array<{ count: number }>; relations: unknown[] } };
    };
    const contacts = doc.resources.contacts;
    const first = contacts.objects[0];
    if (first) first.count = 6;
    contacts.relations = [
      {
        lookup: 'Contact.AccountId',
        parents: { object: 'Account', existing: { where: "Name = 'SFENV account'", limit: 6 } },
        distribution: { mode: 'perParent', count: 1 },
      },
    ];

    const { plan, outcome, written } = await plannedThenWritten(doc);

    const action = plan.actions.find((each) => each.resource === 'contacts');
    expect(action?.objects).toEqual([{ object: 'Contact', wouldCreate: 6, atMost: true }]);
    expect(action?.why).toBe(
      'not applied to this org yet; its dry run read the org before accounts writes: what it ' +
        'draws from those records is counted at most as the file gives it',
    );
    expect(planLines(plan)).toContain('  create   contacts  Contact at most 6 to write');
    expect(outcome.exitCode).toBe(0);
    expect(written('contacts')).toEqual([['Contact', 2]]);
  });

  it('with --quick, reads no preview and no dry run, keeps from the state alone and says so', async () => {
    const state = await applied();
    const calls = world.calls.length;

    const plan = envPlan({ resolved: resolvedOf(document({ accounts: 3 })), org: ORG, state });

    expect(world.calls.length).toBe(calls);
    expect(plan.quick).toBe(true);
    expect(plan.actions.map((a) => [a.resource, a.action])).toEqual([
      ['accounts', 'replace'],
      ['contacts', 'replace'],
    ]);
    const unchanged = envPlan({ resolved: resolvedOf(document()), org: ORG, state });
    expect(unchanged.actions[0]?.why).toBe(
      'applied from the same file; what the org holds of it was not read (--quick)',
    );
    expect(plan.gates.apiRequests).toMatchObject({
      estimate: 0,
      partial: true,
      unread: 'not read: --quick',
    });
    expect(plan.gates.apiRequests.notCounted).toContain('the run of accounts, not dry-run');
  });

  it('refuses the whole apply for what a guard says, and for a checkpoint the checkpoint script refuses', async () => {
    const guarded = await planOf(resolvedOf(document()), undefined, {
      refusal: 'This machine keeps no state of case-flow on TGT.',
    });
    expect(guarded.refusal).toBe('This machine keeps no state of case-flow on TGT.');

    const refusal = { code: 'PERMISSIONS', message: 'Modify All Data is missing.' };
    const checkpointed = await planOf(
      resolvedOf(document({ checkpoint: { before: true } })),
      undefined,
      { checkpointEstimate: { refusal } },
    );
    expect(checkpointed.checkpoints).toEqual([
      { step: 'before', name: 'case-flow before', refusal },
    ]);
    expect(checkpointed.refusal).toBe(
      "The checkpoint the file asks before the first write, 'case-flow before', would be " +
        'refused: Modify All Data is missing. Take checkpoint.before or checkpoint.after out of ' +
        'the file, or fix what refuses it.',
    );
    // Its actions stay what they are: the apply refuses before its first write.
    expect(checkpointed.actions.map((a) => a.action)).toEqual(['create', 'create']);
  });

  it('gives the refusal of the whole apply the code of the guard, of the checkpoint script or of each of the day’s sums that refuses it', async () => {
    const guarded = await planOf(resolvedOf(document()), undefined, {
      refusal: 'This machine keeps no state of case-flow on TGT.',
      refusalCodes: ['NO_STATE'],
    });
    expect(guarded.refusalCodes).toEqual(['NO_STATE']);

    const checkpointed = await planOf(
      resolvedOf(document({ checkpoint: { before: true } })),
      undefined,
      { checkpointEstimate: { refusal: { code: 'PERMISSIONS', message: 'Missing.' } } },
    );
    expect(checkpointed.refusalCodes).toEqual(['PERMISSIONS']);

    const short = await planOf(resolvedOf(document()), undefined, {
      budget: { ...BUDGET, storage: { maxMB: 5, remainingMB: 0 } },
    });
    expect(short.refusal).toContain('of data storage, and TGT has 0 MB left');
    // The day's sum alone refuses it: the plan's code, never one of its resources'.
    expect(short.refusalCodes).toEqual(['ENV_STORAGE_EXCEEDED']);
    expect(planRefusals(short)).toEqual([{ code: 'ENV_STORAGE_EXCEEDED', message: short.refusal }]);
    for (const action of short.actions) expect(action).not.toHaveProperty('refusalCodes');
    const requests = await planOf(resolvedOf(document()), undefined, {
      budget: { ...BUDGET, apiRequests: { remaining: 12, max: 15_000 } },
    });
    expect(requests.refusalCodes).toEqual(['ENV_API_REQUESTS_EXCEEDED']);
  });

  it('gives the codes of the resources blocked by their own refusal first, then the day’s sums’, each in its own words', async () => {
    // The org has no storage left: each seed's own dry run refuses, and so does the sum.
    world = new EnvWorld({
      organizationId: ORG_ID,
      limits: { DataStorageMB: { Max: 5, Remaining: 0 } },
    });
    const plan = await planOf(resolvedOf(document()), undefined, {
      budget: { ...BUDGET, storage: { maxMB: 5, remainingMB: 0 } },
    });

    expect(plan.refusalCodes).toEqual(['SEED_STORAGE_EXCEEDED', 'ENV_STORAGE_EXCEEDED']);
    // The plan's refusal is the sum's, as it was.
    expect(plan.refusal).toMatch(/^The resources the plan writes take about /);
    // The code of a seed is never said in the sentence of the sum.
    expect(planRefusals(plan)).toEqual([
      {
        code: 'SEED_STORAGE_EXCEEDED',
        message: expect.stringMatching(
          /^accounts: its own dry run says a real run would be refused: .* contacts: its own dry run says a real run would be refused: /,
        ),
      },
      { code: 'ENV_STORAGE_EXCEEDED', message: plan.refusal },
    ]);
    expect(planLines(plan).slice(-2)).toEqual([
      `an apply now would be refused (SEED_STORAGE_EXCEEDED): ${planRefusals(plan)[0]?.message}`,
      `an apply now would be refused (ENV_STORAGE_EXCEEDED): ${plan.refusal}`,
    ]);
  });

  it('answers a plan that refuses under refused and wouldBeRefused, as every script answers, its refusal and its codes as they were', async () => {
    const guarded = await planOf(resolvedOf(document()), undefined, {
      refusal: 'This machine keeps no state of case-flow on TGT.',
      refusalCodes: ['NO_STATE'],
    });

    const answer = planAnswer(guarded);

    expect(answer).toMatchObject({
      refusal: 'This machine keeps no state of case-flow on TGT.',
      refusalCodes: ['NO_STATE'],
      refused: { code: 'NO_STATE', message: 'This machine keeps no state of case-flow on TGT.' },
      wouldBeRefused: ['This machine keeps no state of case-flow on TGT.'],
      wouldBeRefusedCodes: ['NO_STATE'],
    });
    expect(answer).not.toHaveProperty('alsoRefused');
    // What --out keeps is the plan, never its answer.
    expect(guarded).not.toHaveProperty('refused');
    const goes = await planOf(resolvedOf(document()), undefined);
    expect(Object.keys(planAnswer(goes))).toEqual(Object.keys(goes));
  });

  it('gives the first refusal under refused and every other under alsoRefused', () => {
    const refusals = refusalsOfAnswer({ refusal: 'Refused.', refusalCodes: ['A', 'B', 'A'] });

    expect(refusedJson(refusals)).toEqual({
      refused: { code: 'A', message: 'Refused.' },
      alsoRefused: [{ code: 'B', message: 'Refused.' }],
    });
    expect(refusedJson(refusalsOfAnswer({}))).toEqual({});
  });

  it('adds each checkpoint’s estimate to the day’s requests, and says one it could not estimate', async () => {
    const estimate = { records: 40, apiRequests: 12, seconds: 3, bytes: 2_048 };
    const resolved = resolvedOf(document({ checkpoint: { before: true, after: 'baseline' } }));
    const plain = await planOf(resolvedOf(document()), undefined);
    const both = await planOf(resolved, undefined, { checkpointEstimate: { estimate } });

    expect(both.checkpoints?.map((c) => [c.step, c.name])).toEqual([
      ['before', 'case-flow before'],
      ['after', 'baseline'],
    ]);
    expect(both.gates.apiRequests.estimate).toBe(plain.gates.apiRequests.estimate + 24);
    expect(planLines(both)).toContain(
      "checkpoint before the first write: 'case-flow before', about 40 records, 12 API requests, 3 s, 0.01 MB on this machine",
    );
    const unread = await planOf(resolved, undefined, {
      checkpointEstimate: { unread: 'exit 1: no answer' },
    });
    expect(unread.gates.apiRequests.notCounted).toEqual(
      expect.arrayContaining([
        'the checkpoint before the first write, not estimated',
        'the checkpoint once applied, not estimated',
      ]),
    );
    // A plan made with --quick reads no estimate, and says so.
    const quick = envPlan({ resolved, org: ORG, state: undefined });
    expect(quick.checkpoints?.[0]?.unread).toBe('not read: --quick');
  });

  it('holds the whole org to the checkpoint after the last apply for --fail-on-drift, an unread comparison included', async () => {
    const state = await applied();
    const kept = await planOf(resolvedOf(document()), state, {
      drift: { checkpoint: 'ck-20261025-090000-a1b2', differs: false },
    });
    const differs = await planOf(resolvedOf(document()), state, {
      drift: { checkpoint: 'ck-20261025-090000-a1b2', differs: true, toDelete: 1 },
    });
    const unread = await planOf(resolvedOf(document()), state, {
      drift: { checkpoint: 'ck-20261025-090000-a1b2', differs: false, unread: 'PERMISSIONS' },
    });

    expect(planDrifts(kept)).toBe(false);
    expect(planDrifts(differs)).toBe(true);
    expect(planDrifts(unread)).toBe(true);
    expect(planLines(unread)).toContain(
      'the whole org against the checkpoint after the last apply (ck-20261025-090000-a1b2): not compared, PERMISSIONS',
    );
  });

  it('says drift and changes for --fail-on-drift and --fail-on-change', async () => {
    const state = await applied();
    const [contact] = world.records('Contact');
    world.org.trash('Contact', String(contact?.['Id']), OTHER_USER);

    const plan = await planOf(resolvedOf(document()), state);

    expect(planDrifts(plan)).toBe(true);
    expect(planChanges(plan)).toBe(false);
    const changed = await planOf(resolvedOf(document({ accounts: 3 })), state);
    expect(planChanges(changed)).toBe(true);
  });

  it('says of a drifted resource whose replace would be refused now what refuses it, under a code even where its script gave none', async () => {
    const state = await applied();
    const [contact] = world.records('Contact');
    world.org.trash('Contact', String(contact?.['Id']), OTHER_USER);
    const refusal = 'TGT runs a flow as contacts are deleted: --accept-automation.';
    const refusing = async (codes?: string[]) => {
      const previews = await previewsOf(state);
      const run = previews['contacts']?.[0];
      if (run === undefined || !('preview' in run)) throw new Error('no preview');
      run.preview = {
        ...run.preview,
        refusals: [refusal],
        ...(codes ? { refusalCodes: codes } : {}),
      };
      return previews;
    };
    const contactsOf = (plan: EnvPlan) => plan.actions.find((a) => a.resource === 'contacts');

    const coded = await refusing(['AUTOMATION_NOT_ACCEPTED']);
    const plan = await planOf(resolvedOf(document()), state, { previews: coded });

    expect(contactsOf(plan)).toMatchObject({
      action: 'drifted',
      why:
        'its records changed since it was applied: Contact 1 gone. Left as they are, the other ' +
        `resources applied all the same: replacing it would be refused now: ${refusal}`,
      replaceRefusalCodes: ['AUTOMATION_NOT_ACCEPTED'],
    });
    // It refuses the replace alone: the plan goes, and says the drift.
    expect(plan.refusal).toBeUndefined();
    expect(planDrifts(plan)).toBe(true);
    // Asked, the replace is refused in the same words.
    const asked = { previews: coded, replaceDrifted: true };
    expect(contactsOf(await planOf(resolvedOf(document()), state, asked))).toMatchObject({
      action: 'blocked',
      refusal: `a removal of its runs would be refused now: ${refusal}`,
      refusalCodes: ['AUTOMATION_NOT_ACCEPTED'],
    });
    const uncoded = await planOf(resolvedOf(document()), state, { previews: await refusing() });
    expect(contactsOf(uncoded)?.replaceRefusalCodes).toEqual(['RESOURCE_BLOCKED']);
  });

  it('says of a drifted resource that its replace would be refused for what depends on it, which runs again with it', async () => {
    const state = await applied();
    const [account] = world.records('Account');
    world.org.edit('Account', String(account?.['Id']), { Name: 'Renamed' }, OTHER_USER);
    const previews = await previewsOf(state);
    const run = previews['contacts']?.[0];
    if (run === undefined || !('preview' in run)) throw new Error('no preview');
    const refusal = 'TGT runs a flow as contacts are deleted: --accept-automation.';
    run.preview = {
      ...run.preview,
      refusals: [refusal],
      refusalCodes: ['AUTOMATION_NOT_ACCEPTED'],
    };

    const plan = await planOf(resolvedOf(document()), state, { previews });

    expect(plan.actions.map((a) => [a.resource, a.action])).toEqual([
      ['accounts', 'drifted'],
      ['contacts', 'keep'],
    ]);
    expect(plan.actions[0]?.why).toContain(
      `replacing it would be refused now: contacts, which runs again with it: ${refusal}`,
    );
    expect(plan.actions[0]?.replaceRefusalCodes).toEqual(['AUTOMATION_NOT_ACCEPTED']);
    // Asked, the replace is refused for it: the control of what the plan said.
    const asked = await planOf(resolvedOf(document()), state, { previews, replace: ['accounts'] });
    expect(asked.refusalCodes).toEqual(['AUTOMATION_NOT_ACCEPTED']);
  });

  it('holds a kept resource whose records could not be read to be no proof the org holds it, unless the whole org is read', async () => {
    const state = await applied();
    const read = await previewsOf(state);
    const previews = { ...read, accounts: [{ n: 1, failed: 'exit 1: ECONNRESET' }] };

    const plan = await planOf(resolvedOf(document()), state, { previews });

    expect(plan.actions.find((action) => action.resource === 'accounts')).toMatchObject({
      action: 'blocked',
      heldUnread: true,
    });
    expect(plan.actions.find((action) => action.resource === 'contacts')).not.toHaveProperty(
      'heldUnread',
    );
    expect(planDrifts(plan)).toBe(true);
    // The whole org holds what the checkpoint after the apply holds, those records among it.
    const drift = { checkpoint: 'ck-20261025-090330-a1b2', differs: false };
    expect(planDrifts({ ...plan, drift })).toBe(false);
  });

  it('holds a resource gone from the file, or given another kind, whose records could not be read to be no proof either', async () => {
    const state = await applied();
    const read = await previewsOf(state);
    const failed = [{ n: 1, failed: 'exit 1: ECONNRESET' }];
    const notRead = {
      action: 'blocked',
      heldUnread: true,
      refusal: 'what the org holds of it could not be read (run 1: exit 1: ECONNRESET): plan again',
    };

    const gone = await planOf(resolvedOf(document({ contacts: false })), state, {
      previews: { ...read, contacts: failed },
    });
    expect(gone.actions[0]).toMatchObject({ resource: 'contacts', ...notRead });
    expect(planDrifts(gone)).toBe(true);
    // Read, and as it was written: gone from the file alone, it is no drift.
    const held = await planOf(resolvedOf(document({ contacts: false })), state);
    expect(held.actions[0]).not.toHaveProperty('heldUnread');
    expect(planDrifts(held)).toBe(false);

    // Its former runs are taken back first: a masking of that name was planned over them unread.
    const masked = {
      version: 1,
      name: 'case-flow',
      masking: {
        'contact-points': { rules: [{ fieldPattern: 'Contact.Email', ruleType: 'nullify' }] },
      },
      resources: { accounts: { kind: 'mask', rules: 'contact-points', object: 'Contact' } },
    };
    const [accounts] = classifyResources({
      resolved: resolvedOf(masked),
      state: await withStatus(state, 'contacts', 'destroyed'),
      previews: { accounts: failed },
    });
    expect(accounts).toMatchObject({
      action: 'replace',
      heldUnread: true,
      refusal: notRead.refusal,
    });
  });

  it('prints each action with why, the totals, the gates and the refusal a real apply would meet', async () => {
    const plan = await planOf(resolvedOf(document()), undefined, {
      budget: { ...BUDGET, apiRequests: { remaining: 1, max: 15_000 } },
    });

    const lines = planLines(plan);

    expect(lines[0]).toBe(`plan of case-flow on TGT (developer, ${ORG_ID})`);
    expect(lines).toContain('state: none on this machine');
    expect(lines).toContain('  blocked  accounts  Account 2 to write');
    expect(lines).toContain(
      'totals: 0 to create, 0 to replace, 0 to delete, 0 kept, 0 drifted, 2 blocked',
    );
    expect(lines).toContain(
      'API requests: about 79, 1 left; not counted: what contacts draws from the records ' +
        'accounts writes first',
    );
    // Its code named, as a dry run names what a real run would meet.
    expect(lines.at(-1)).toMatch(
      /^an apply now would be refused \(ENV_API_REQUESTS_EXCEEDED\): The resources the plan writes/,
    );
  });
});

describe('the order', () => {
  it('runs each resource after what it depends on, ties in the order given', () => {
    const deps: Record<string, string[]> = { contacts: ['accounts'], cases: ['contacts'] };

    // At each turn, the first given whose dependencies are placed.
    expect(
      dependencyOrder(['cases', 'contacts', 'accounts', 'assets'], (n) => deps[n] ?? []),
    ).toEqual(['accounts', 'contacts', 'cases', 'assets']);
    expect(dependencyOrder(['assets', 'contacts', 'accounts'], (n) => deps[n] ?? [])).toEqual([
      'assets',
      'accounts',
      'contacts',
    ]);
  });

  it('takes runs back the last applied first, by what each depended on when it was applied', async () => {
    const state = await applied();

    expect(removalOrder(state, ['accounts', 'contacts'])).toEqual(['contacts', 'accounts']);
    expect(removalOrder(state, ['contacts', 'accounts'])).toEqual(['contacts', 'accounts']);
  });

  it('takes a users resource back after every other, whatever the order it was applied in', async () => {
    const state = await applied();
    const testers = {
      kind: 'users' as const,
      fingerprint: 'c'.repeat(64),
      dependsOn: [],
      status: 'applied' as const,
      runs: [],
    };
    const withUsers = { ...state, resources: { testers, ...state.resources } };

    expect(removalOrder(withUsers, ['accounts', 'contacts', 'testers'])).toEqual([
      'contacts',
      'accounts',
      'testers',
    ]);
    // Negative control: without its kind, it is one more resource in the order given.
    const seeded = {
      ...withUsers,
      resources: { ...withUsers.resources, testers: { ...testers, kind: 'seed' as const } },
    };
    expect(removalOrder(seeded, ['accounts', 'contacts', 'testers'])).toEqual([
      'testers',
      'contacts',
      'accounts',
    ]);
  });
});

describe('the lines of a plan', () => {
  const plan = (over: Partial<EnvPlan> = {}): EnvPlan => ({
    env: 'uat-after-refresh',
    org: { organizationId: '00D000000000002AAA', kind: 'sandbox', alias: 'uat' },
    state: { found: false },
    actions: [],
    totals: { create: 0, keep: 0, replace: 0, delete: 0, drifted: 0, blocked: 0 },
    gates: { apiRequests: { estimate: 0, partial: false }, storage: { bytes: 0 }, emails: [] },
    ...over,
  });

  it('name a sandbox by its My Domain on a sandbox’s host, and by its kind alone on another', () => {
    expect(
      planLines(
        plan({
          org: {
            organizationId: '00D000000000002AAA',
            kind: 'sandbox',
            alias: 'uat',
            host: 'acme--uat.sandbox.my.salesforce.com',
          },
        }),
      )[0],
    ).toBe('plan of uat-after-refresh on uat (sandbox acme--uat, 00D000000000002AAA)');
    expect(
      planLines(
        plan({
          org: {
            organizationId: '00D000000000002AAA',
            kind: 'sandbox',
            alias: 'uat',
            host: 'example.my.salesforce.com',
          },
        }),
      )[0],
    ).toBe('plan of uat-after-refresh on uat (sandbox, 00D000000000002AAA)');
  });

  it('say the state of the sandbox before its refresh where none is kept for its Id, set aside', () => {
    const lines = planLines(
      plan({
        state: {
          found: false,
          refreshed: {
            organizationId: '00D000000000001AAA',
            serial: 9,
            updatedAt: '2026-11-14T10:00:00.000Z',
            setAside: '/home/dev/.sandforge/env/00D000000000001AAA/uat-after-refresh',
          },
        },
      }),
    );

    expect(lines[1]).toBe(
      'state: none for this Organization Id; uat was refreshed since the last apply, which this ' +
        'machine kept under 00D000000000001AAA (serial 9, 2026-11-14): the refresh took what it ' +
        'held, and this apply starts anew. That state is set aside, kept: ' +
        '/home/dev/.sandforge/env/00D000000000001AAA/uat-after-refresh',
    );
  });

  it('say the emails to people, accepted by the line or not, and what the audits after the apply cost', () => {
    const asked = (accepted: boolean) =>
      planLines(
        plan({
          gates: {
            apiRequests: { estimate: 0, partial: false },
            storage: { bytes: 0 },
            emails: [],
            emailsToPeople: { count: 2, accepted },
          },
        }),
        'apply',
        { audits: 'audits after the apply: deliverability, about 1 to 2 API requests' },
      );

    expect(asked(false)).toContain(
      'emails to people: 2, which the line accepts with --accept-user-emails',
    );
    expect(asked(true)).toContain(
      'emails to people: 2, accepted by the line (--accept-user-emails)',
    );
    expect(asked(true)).toContain(
      'audits after the apply: deliverability, about 1 to 2 API requests',
    );
    // None to people, none said.
    expect(planLines(plan()).some((line) => line.startsWith('emails to people'))).toBe(false);
  });

  it('say what a sandbox marked Staging is asked before, accepted by the line or not', () => {
    const asked = (accepted: boolean) =>
      planLines(
        plan({
          gates: {
            apiRequests: { estimate: 0, partial: false },
            storage: { bytes: 0 },
            emails: [],
            staging: { resources: ['accounts', 'cases'], accepted },
          },
        }),
      );

    expect(asked(false)).toContain(
      'sandbox marked Staging: asked before accounts, cases, which the line accepts with --accept-staging',
    );
    expect(asked(true)).toContain(
      'sandbox marked Staging: asked before accounts, cases, accepted by the line (--accept-staging)',
    );
    expect(planLines(plan()).some((line) => line.includes('Staging'))).toBe(false);
  });
});

describe('the plan of a destroy', () => {
  it('takes back every resource the state holds, the last applied first, each with what the org holds', async () => {
    const state = await applied();

    const plan = destructionPlan({
      resolved: resolvedOf(document()),
      org: ORG,
      state,
      previews: await previewsOf(state),
    });

    expect(plan.actions.map((a) => [a.resource, a.action])).toEqual([
      ['contacts', 'delete'],
      ['accounts', 'delete'],
    ]);
    expect(plan.actions[0]?.objects).toEqual([
      { object: 'Contact', present: 2, gone: 0, changed: 0 },
    ]);
    expect(plan.totals.delete).toBe(2);
    expect(plan.refusal).toBeUndefined();
  });

  it('is refused as a whole when a removal would be refused now, before its first delete', async () => {
    const state = await applied();
    const previews = await previewsOf(state);
    const run = previews['accounts']?.[0];
    if (run === undefined || !('preview' in run)) throw new Error('no preview');
    run.preview.refusals.push('TGT runs a flow as accounts are deleted.');

    const plan = destructionPlan({ resolved: resolvedOf(document()), org: ORG, state, previews });

    expect(plan.actions.map((a) => a.action)).toEqual(['delete', 'blocked']);
    expect(plan.refusal).toBe(
      'accounts: a removal of its runs would be refused now: TGT runs a flow as accounts are ' +
        'deleted. Nothing was deleted.',
    );
  });
});

describe('the plan of a forge resource', () => {
  /** A file cloning marked accounts from the uat role. */
  const forgeDocument = {
    version: 1,
    name: 'case-flow',
    orgs: { uat: { alias: 'SRC' } },
    resources: {
      cloned: {
        kind: 'forge',
        source: 'uat',
        tables: [{ object: 'Account', where: "Name = 'SFENV'" }],
      },
    },
  };

  /** The file, its source read as `read` says, or not read at all. */
  function forgeResolved(read?: { organizationId: string } | { refusal: string }): EnvFileResolved {
    const result = readEnvFile(
      forgeDocument,
      fileFolder,
      {},
      read !== undefined ? { sources: { cloned: read } } : {},
    );
    if ('refusals' in result) throw new Error(JSON.stringify(result.refusals));
    return result.resolved;
  }

  /**
   * A clone's dry run that counts two accounts, `wouldBeRefused` what it says
   * a real run would meet, `wouldBeRefusedCodes` the code of each.
   */
  function dryRunOf(wouldBeRefused?: string[], wouldBeRefusedCodes?: string[]): EnvDryRun {
    return {
      answer: {
        tool: 'sandforge-clone',
        version: 1,
        dryRun: true,
        result: { wouldInsertCount: 2, failedCount: 0 },
        writePlan: {
          totalRows: 2,
          storageBytes: 4096,
          objects: [{ objectApiName: 'Account', rows: 2, storageBytes: 4096 }],
        },
        ...(wouldBeRefused !== undefined ? { wouldBeRefused } : {}),
        ...(wouldBeRefusedCodes !== undefined ? { wouldBeRefusedCodes } : {}),
      },
    };
  }

  const planWith = (resolved: EnvFileResolved, dryRuns: Record<string, EnvDryRun> = {}) =>
    envPlan({ resolved, org: ORG, state: undefined, previews: {}, dryRuns, budget: BUDGET });

  it('blocks a resource whose source the plan did not read, or could not, before any dry run', () => {
    const unread = planWith(forgeResolved());
    const refused = planWith(
      forgeResolved({ refusal: 'the uat org (SRC) could not be reached: expired' }),
    );

    expect(unread.actions[0]).toMatchObject({
      kind: 'forge',
      action: 'blocked',
      refusal: 'its source, the uat org, was not read: plan again',
    });
    expect(refused.actions[0]?.refusal).toBe('the uat org (SRC) could not be reached: expired');
  });

  it('counts what its dry run’s gate counts, and leaves its requests out of the sum, saying so', () => {
    const plan = planWith(forgeResolved({ organizationId: '00D000000000008AAA' }), {
      cloned: dryRunOf(),
    });

    expect(plan.actions[0]).toMatchObject({
      action: 'create',
      objects: [{ object: 'Account', wouldCreate: 2 }],
      gates: { storageBytes: 4096, emails: [] },
    });
    expect(plan.actions[0]?.gates).not.toHaveProperty('apiRequests');
    expect(plan.gates.apiRequests).toMatchObject({
      estimate: 0,
      partial: true,
      notCounted: ['the requests of the run of cloned, which its script does not estimate'],
    });
    expect(plan.gates.storage.bytes).toBe(4096);
  });

  it('blocks a resource its own dry run says a real run would be refused, in the clone’s words', () => {
    const plan = planWith(forgeResolved({ organizationId: '00D000000000008AAA' }), {
      cloned: dryRunOf(['The run would write 2 records, more than --max-total 1.']),
    });

    expect(plan.actions[0]).toMatchObject({
      action: 'blocked',
      refusal:
        'its own dry run says a real run would be refused: The run would write 2 records, more than --max-total 1.',
    });
  });

  it('names no record Id of what its dry run says a real run would be refused for, answered or not: the resource, the plan and its lines count each one', () => {
    // Live, the clone refused a root of a UserLicense by its Id: the line it
    // said counted it, the plan and the apply quoted it as the clone said it.
    const notAnswered = planWith(forgeResolved({ organizationId: '00D000000000008AAA' }), {
      cloned: {
        failed: 'exit 1: refused (ROOT_NEVER_CREATED): --record [1 record Id] (a UserLicense)',
        refused: {
          code: 'ROOT_NEVER_CREATED',
          message:
            '--record 100000000000001AAA (a UserLicense): no user can create UserLicense ' +
            'records in TGT. No record was read or written.',
        },
      },
    });
    const answered = planWith(forgeResolved({ organizationId: '00D000000000008AAA' }), {
      cloned: dryRunOf(
        [
          'Owners given to users TGT holds inactive: 005000000000002AAA, given the records of ' +
            '005000000000001AAA, 005000000000003AAA.',
        ],
        ['OWNER_MAP_INACTIVE'],
      ),
    });

    expect(notAnswered.actions[0]).toMatchObject({
      action: 'blocked',
      refusal:
        'its own dry run says a real run would be refused: --record [1 record Id] (a ' +
        'UserLicense): no user can create UserLicense records in TGT. No record was read or written.',
      refusalCodes: ['ROOT_NEVER_CREATED'],
    });
    expect(answered.actions[0]).toMatchObject({
      action: 'blocked',
      refusal:
        'its own dry run says a real run would be refused: Owners given to users TGT holds ' +
        'inactive: [1 record Id], given the records of [2 record Ids].',
      refusalCodes: ['OWNER_MAP_INACTIVE'],
    });
    for (const plan of [notAnswered, answered]) {
      const said = `${JSON.stringify(plan)}\n${planLines(plan).join('\n')}`;
      expect(said).toContain('[1 record Id]');
      expect(said).not.toMatch(/(?:100|005)0000000000\d\dAAA/);
      // The org stays named by its Organization Id, as the plan's head names it.
      expect(said).toContain(ORG.organizationId);
    }
  });

  it('gives a resource its dry run blocks, and the plan, the codes the clone gave what it says, and RESOURCE_BLOCKED to the plan’s own words', () => {
    const coded = planWith(forgeResolved({ organizationId: '00D000000000008AAA' }), {
      cloned: dryRunOf(
        ['TGT runs automation on the records this clone inserts.', 'More than its maxTotal.'],
        ['AUTOMATION_NOT_ACCEPTED', 'MAX_TOTAL_EXCEEDED'],
      ),
    });
    expect(coded.actions[0]).toMatchObject({
      action: 'blocked',
      refusalCodes: ['AUTOMATION_NOT_ACCEPTED', 'MAX_TOTAL_EXCEEDED'],
    });
    expect(coded.refusalCodes).toEqual(['AUTOMATION_NOT_ACCEPTED', 'MAX_TOTAL_EXCEEDED']);

    // A clone of an earlier version, which gave no codes, and a source the
    // plan did not read: the resource has none of its script's, and the
    // plan says it blocked under its own.
    for (const plan of [
      planWith(forgeResolved({ organizationId: '00D000000000008AAA' }), {
        cloned: dryRunOf(['More than its maxTotal.']),
      }),
      planWith(forgeResolved()),
    ]) {
      expect(plan.actions[0]?.action).toBe('blocked');
      expect(plan.actions[0]).not.toHaveProperty('refusalCodes');
      expect(plan.refusalCodes).toEqual(['RESOURCE_BLOCKED']);
    }
  });
});

describe('the plan of a frozen resource', () => {
  const DIGEST = `sha256:${'c'.repeat(64)}`;
  /** A file loading the claims dataset, from a folder outside the project. */
  const frozenDocument = {
    version: 1,
    name: 'case-flow',
    resources: {
      claims: {
        kind: 'frozen',
        config: 'claims.frozen.json',
        dataset: { path: '/data/claims', version: '1.0.0', digest: DIGEST },
      },
    },
  };

  /** The file, its dataset read as `read` says, or not read at all. */
  function frozenResolved(
    read?: { digest: string; version: string } | { refusal: string },
  ): EnvFileResolved {
    writeFileSync(
      join(fileFolder, 'claims.frozen.json'),
      JSON.stringify({ rootObject: 'Account', axes: [], edgeCases: [] }),
    );
    const result = readEnvFile(
      frozenDocument,
      fileFolder,
      {},
      read !== undefined ? { datasets: { claims: read } } : {},
    );
    if ('refusals' in result) throw new Error(JSON.stringify(result.refusals));
    return result.resolved;
  }

  /** A load's dry run that would insert two accounts, `refused` the handler's refusal. */
  function dryRunOf(refused?: string, plan: Record<string, unknown> = {}): EnvDryRun {
    return {
      answer: {
        tool: 'sandforge-frozen',
        step: 'load',
        posted: refused
          ? [
              {
                type: 'frozen:load:preview:error',
                payload: { message: refused, code: 'GUARD_REFUSED' },
              },
            ]
          : [{ type: 'frozen:load:preview:response', payload: { plan } }],
        ...(refused
          ? {}
          : {
              objects: [
                {
                  objectApiName: 'Account',
                  fromFiles: 2,
                  toInsert: 2,
                  toLink: 0,
                  notSent: 0,
                  toPurge: 0,
                  toDeactivate: 0,
                },
              ],
            }),
      },
    };
  }

  /** A state holding the claims resource applied from `fingerprint`, its one load ended. */
  function appliedState(fingerprint: string): EnvState {
    const state = newEnvState({
      env: 'case-flow',
      org: { organizationId: ORG_ID, kind: 'developer', username: 'test-user@example.com' },
      fileDigest: 'a'.repeat(64),
      sandforgeVersion: '1.68.0',
    });
    const running = runStarted(state, {
      resource: 'claims',
      kind: 'frozen',
      fingerprint,
      dependsOn: [],
      run: {
        script: 'sandforge-frozen',
        sas: 'frozen/claims',
        startedAt: new Date(T0).toISOString(),
      },
    });
    return stepEnded(running, {
      resource: 'claims',
      status: 'applied',
      run: { endedAt: new Date(T0).toISOString(), exitCode: 0, objects: [] },
    });
  }

  /** What a preview of the load's removal says: two accounts in the org, as loaded. */
  const previewOf = (refreshed?: EnvRefreshed): EnvRunPreview => ({
    n: 1,
    preview: {
      tool: 'sandforge-frozen',
      preview: {
        planned: 2,
        objects: [
          {
            objectApiName: 'Account',
            planned: 2,
            toDelete: 2,
            alreadyGone: 0,
            changedSince: 0,
            keptChanged: 0,
            changedBy: {},
            undeletable: 0,
            notVisible: 0,
            unread: 0,
            reasons: [],
          },
        ],
        userNames: {},
      },
      refusals: [],
      removalAlone: [],
    },
    ...(refreshed !== undefined ? { refreshed } : {}),
  });

  const planWith = (resolved: EnvFileResolved, over: Partial<EnvPlanInput> = {}) =>
    envPlan({
      resolved,
      org: ORG,
      state: undefined,
      previews: {},
      dryRuns: {},
      budget: BUDGET,
      ...over,
    });

  it('blocks a resource whose dataset the plan did not read, or is not the one pinned, before any dry run', () => {
    const unread = planWith(frozenResolved());
    const moved = planWith(
      frozenResolved({ refusal: 'its dataset at /data/claims has the digest x' }),
    );

    expect(unread.actions[0]).toMatchObject({
      kind: 'frozen',
      action: 'blocked',
      // Resolved as the platform resolves it: under a drive on Windows.
      refusal: `its dataset at ${resolve('/data/claims')} was not read: plan again`,
    });
    expect(moved.actions[0]?.refusal).toBe('its dataset at /data/claims has the digest x');
  });

  it('counts exactly what its dry run would insert, says what the load would leave out, and leaves its requests out of the sum', () => {
    const plan = planWith(frozenResolved({ digest: DIGEST, version: '1.0.0' }), {
      dryRuns: {
        claims: dryRunOf(undefined, {
          removals: [
            {
              objectApiName: 'Account',
              field: 'Tax__c',
              reason: 'may-hold-masks',
              affectedRecords: 2,
            },
          ],
        }),
      },
    });

    expect(plan.actions[0]).toMatchObject({
      action: 'create',
      objects: [{ object: 'Account', wouldCreate: 2 }],
      gates: { storageBytes: 4096, emails: [] },
    });
    expect(plan.actions[0]?.why).toContain(
      'not applied to this org yet; it would leave out, encrypted in the target, Account.Tax__c (2)',
    );
    expect(plan.gates.apiRequests.notCounted).toEqual([
      'the requests of the run of claims, which its script does not estimate',
    ]);
  });

  it('blocks a resource its load refuses, in the handler’s own words', () => {
    const plan = planWith(frozenResolved({ digest: DIGEST, version: '1.0.0' }), {
      dryRuns: { claims: dryRunOf('Refusing frozen-dataset load on protected environment TGT') },
    });

    expect(plan.actions[0]).toMatchObject({
      action: 'blocked',
      refusal:
        'its own dry run says a real run would be refused: Refusing frozen-dataset load on protected environment TGT',
    });
  });

  it('keeps it while its verification passes, says it drifted, naming the object, when one FAILED, and blocks it when it could not say', () => {
    const resolved = frozenResolved({ digest: DIGEST, version: '1.0.0' });
    const state = appliedState(resolved.resources[0]?.fingerprint ?? '');
    const planned = (refreshed?: EnvRefreshed) =>
      planWith(resolved, { state, previews: { claims: [previewOf(refreshed)] } }).actions[0];

    expect(planned({ failed: [] })).toMatchObject({ action: 'keep' });
    expect(planned({ failed: ['Account FAILED (1 of 2 found)'] })).toMatchObject({
      action: 'drifted',
      why: expect.stringContaining('its verification: Account FAILED (1 of 2 found)'),
    });
    expect(planned({ unread: 'NO_LOAD' })).toMatchObject({
      action: 'blocked',
      refusal: expect.stringContaining('run 1: its verification did not say (NO_LOAD)'),
    });
    // Positive control: without a verification the preview alone keeps it.
    expect(planned()).toMatchObject({ action: 'keep' });
    // A check not made fails nothing, and is said beside what was found.
    const notChecked = 'not fully checked: its presence keys';
    expect(planned({ failed: [], notChecked })).toMatchObject({
      action: 'keep',
      why: 'applied, and the org holds its 2 record(s) as written; ' + notChecked,
    });
    expect(planned({ failed: ['Account FAILED (1 of 2 found)'], notChecked })).toMatchObject({
      action: 'drifted',
      why: expect.stringMatching(/its verification: Account FAILED .*; not fully checked: /s),
    });
  });

  it('counts in the org the records a removal would keep for records that stay under them', () => {
    const resolved = frozenResolved({ digest: DIGEST, version: '1.0.0' });
    const read = previewOf();
    if (!('preview' in read)) throw new Error('no preview');
    const [accounts] = read.preview.preview.objects;
    Object.assign(accounts, { toDelete: 1, keptDependents: 1 });

    const plan = planWith(resolved, {
      state: appliedState(resolved.resources[0]?.fingerprint ?? ''),
      previews: { claims: [read] },
    });

    expect(plan.actions[0]).toMatchObject({
      action: 'keep',
      objects: [{ object: 'Account', present: 2 }],
    });
  });
});

describe('the plan of a resource drawing its parents from another', () => {
  /** Accounts, then contacts drawn from the accounts it created. */
  const drawingDocument = {
    version: 1,
    name: 'case-flow',
    resources: {
      accounts: {
        kind: 'seed',
        objects: [
          {
            object: 'Account',
            count: 2,
            fields: [
              { fieldApiName: 'Name', ruleType: 'static', config: { staticValue: 'SFENV a' } },
            ],
          },
        ],
      },
      contacts: {
        kind: 'seed',
        objects: [
          {
            object: 'Contact',
            count: 4,
            fields: [
              { fieldApiName: 'LastName', ruleType: 'static', config: { staticValue: 'SFENV c' } },
            ],
          },
        ],
        relations: [
          {
            lookup: 'Contact.AccountId',
            parents: { from: 'accounts.Account' },
            distribution: { mode: 'perParent', count: 1 },
          },
        ],
      },
    },
  };

  it('counts at most as the file gives it what it draws from a resource that runs first, and says so', async () => {
    const resolved = resolvedOf(drawingDocument);

    const plan = await planOf(resolved, undefined, {
      draws: {
        contacts: {
          draws: [{ lookup: 'Contact.AccountId', from: 'accounts', object: 'Account' }],
          refusals: [],
        },
      },
    });

    const contacts = plan.actions.find((action) => action.resource === 'contacts');
    expect(contacts).toMatchObject({
      action: 'create',
      objects: [{ object: 'Contact', wouldCreate: 4, atMost: true }],
      draws: [{ lookup: 'Contact.AccountId', from: 'accounts', object: 'Account' }],
    });
    expect(contacts?.why).toBe(
      'not applied to this org yet; it draws its parents from the records accounts creates in this apply, which nobody knows before it runs: counted at most as the file gives it',
    );
    expect(planLines(plan)).toContain(
      '           Contact.AccountId draws its parents from the Account records accounts creates first',
    );
  });

  it('says how many parents it draws from a resource that ran, and counts them as no more than at most', () => {
    const resolved = resolvedOf(drawingDocument);

    const plan = envPlan({
      resolved,
      org: ORG,
      state: undefined,
      previews: {},
      dryRuns: {},
      budget: BUDGET,
      draws: {
        contacts: {
          draws: [{ lookup: 'Contact.AccountId', from: 'accounts', object: 'Account', parents: 2 }],
          refusals: [],
        },
      },
    });

    expect(plan.actions.find((each) => each.resource === 'contacts')?.draws).toEqual([
      { lookup: 'Contact.AccountId', from: 'accounts', object: 'Account', parents: 2 },
    ]);
    expect(planLines(plan)).toContain(
      '           Contact.AccountId draws its parents from the 2 Account record(s) accounts created',
    );
  });

  it('blocks it, before the apply’s first write, when its draw cannot be handed its parents', () => {
    const resolved = resolvedOf(drawingDocument);

    const plan = envPlan({
      resolved,
      org: ORG,
      state: undefined,
      previews: {},
      dryRuns: {},
      budget: BUDGET,
      draws: {
        contacts: {
          draws: [{ lookup: 'Contact.AccountId', from: 'accounts', object: 'Account' }],
          refusals: [
            'the relation on Contact.AccountId draws its parents from the Account records accounts created, and it created none',
          ],
        },
      },
    });

    expect(plan.actions.find((action) => action.resource === 'contacts')).toMatchObject({
      action: 'blocked',
      refusal:
        'the relation on Contact.AccountId draws its parents from the Account records accounts created, and it created none',
    });
    expect(plan.refusal).toContain('contacts (the relation on Contact.AccountId');
  });
});

describe('the plan of a seed after a replay', () => {
  /** A seed of one object, its field given, run after what `dependsOn` names. */
  const seed = (object: string, field: string, dependsOn?: string[]) => ({
    kind: 'seed',
    ...(dependsOn !== undefined ? { dependsOn } : {}),
    objects: [
      {
        object,
        count: 2,
        fields: [{ fieldApiName: field, ruleType: 'static', config: { staticValue: 'SFENV' } }],
      },
    ],
  });
  /**
   * The recipe after a refresh: the testers' records replayed, a seed after
   * the replay, another after that seed, and one that waits for neither.
   */
  const recipe = {
    version: 1,
    name: 'uat-after-refresh',
    resources: {
      'test-data': { kind: 'replay', checkpoint: { id: 'ck-20261114-174750-5e38' } },
      'demo-accounts': seed('Account', 'Name', ['test-data']),
      'demo-contacts': seed('Contact', 'LastName', ['demo-accounts']),
      'own-cases': seed('Case', 'Subject'),
    },
  };
  /** The file read as a plan reads it: each replay's checkpoint resolved to one this machine keeps. */
  const resolvedWith = (doc: { resources: Record<string, { kind: string }> }) => {
    const replays = Object.entries(doc.resources).filter(([, each]) => each.kind === 'replay');
    const read = readEnvFile(
      doc,
      fileFolder,
      {},
      {
        checkpoints: Object.fromEntries(
          replays.map(([name], at) => [
            name,
            {
              checkpointId: `ck-20261114-17475${at}-5e38`,
              organizationId: '00D000000000008AAA',
            },
          ]),
        ),
      },
    );
    if ('refusals' in read) throw new Error(JSON.stringify(read.refusals));
    return read.resolved;
  };
  const NOTE =
    'it runs after the replay test-data: what it writes is added to the records the replay ' +
    'puts back from the checkpoint, never in their place; leave it out of the file if the ' +
    'checkpoint already holds the data it would seed';

  it('says of a seed that runs after a replay, directly or through what it depends on, that it writes beside what the replay puts back, and refuses nothing', () => {
    const plan = envPlan({ resolved: resolvedWith(recipe), org: ORG, state: undefined });
    const of = (name: string) => plan.actions.find((action) => action.resource === name);

    expect(of('demo-accounts')).toMatchObject({ action: 'create', notes: [NOTE] });
    expect(of('demo-contacts')).toMatchObject({ action: 'create', notes: [NOTE] });
    expect(of('own-cases')?.notes).toBeUndefined();
    expect(of('test-data')?.notes).toBeUndefined();
    expect(plan.actions.every((action) => action.refusal === undefined)).toBe(true);
    expect(plan.refusal).toBeUndefined();
    // On a terminal, under its action, as every note.
    const lines = planLines(plan);
    const at = lines.findIndex((line) => line.startsWith('  create   demo-accounts'));
    expect(at).toBeGreaterThan(-1);
    expect(lines.slice(at, at + 4)).toContain(`           ${NOTE}`);
  });

  it('names every replay it runs after, and says nothing of a seed with no replay before it', () => {
    const twice = {
      ...recipe,
      resources: {
        ...recipe.resources,
        archive: { kind: 'replay', checkpoint: { id: 'ck-20261020-101500-a1b2' } },
        'demo-accounts': seed('Account', 'Name', ['test-data', 'archive']),
      },
    };
    const plan = envPlan({ resolved: resolvedWith(twice), org: ORG, state: undefined });
    expect(plan.actions.find((action) => action.resource === 'demo-accounts')?.notes).toEqual([
      'it runs after the replays test-data, archive: what it writes is added to the records ' +
        'the replays put back from their checkpoints, never in their place; leave it out of ' +
        'the file if the checkpoints already hold the data it would seed',
    ]);

    const alone = { ...recipe, resources: { 'demo-accounts': seed('Account', 'Name') } };
    const without = envPlan({ resolved: resolvedWith(alone), org: ORG, state: undefined });
    expect(without.actions[0]?.notes).toBeUndefined();
  });
});
