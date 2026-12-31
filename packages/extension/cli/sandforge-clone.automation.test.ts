import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection, DescribeSObjectResult } from 'jsforce';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
// The sessions stay the real ones unless a test gives the orgs it runs against.
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});

// The checkpoint a run takes first is the command line's own glue, tested on
// its own: here, when the clone asks it what, and what it does with the answer.
vi.mock('./beforeRunCheckpoint.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./beforeRunCheckpoint.js')>();
  return { ...actual, commandCheckpoints: vi.fn(actual.commandCheckpoints) };
});

import type { RunCheckpointEstimate, RunCheckpointTaken } from '@sandforge/shared';
import { forgetRefusedSessions } from '../src/core/connection/refusedSession.js';
import { loadOrg, makeConn } from './sfSession.js';
import { endingSession } from './testing/endedSession.js';
import {
  commandCheckpoints,
  type CommandCheckpointAsk,
  type CommandCheckpoints,
} from './beforeRunCheckpoint.js';
import {
  BEFORE_RUN_DELETED_WORDS,
  type BeforeRunTake,
} from '../src/modules/checkpoint/beforeRunCheckpoint.js';
import { CHECKPOINT_STOPPED_WORDS } from '../src/modules/forge/ForgeRunGate.js';
import { ORG_REACTION_MOST } from '../src/modules/audit/orgReaction.js';
import { LOCK_RESENDS_NOT_COUNTED } from '../src/core/engine/lockedRows.js';
import { EMAIL_NOT_PERMITTED } from '../src/modules/forge/targetDeliverability.js';
import { selectRows, type FakeRow } from '../src/test/fakeSoql.js';
import {
  HIDDEN_FLOW_LABEL,
  HIDDEN_METADATA,
  HIDDEN_VERSION,
  HIDING_PACKAGE,
  hiddenFlowRow,
} from '../src/test/hiddenFlowOrg.js';
import {
  memoryPermissionOrg,
  type MemoryPermissionOrgSetup,
} from '../src/test/memoryPermissionOrg.js';
import { CLONE_ORG_PLAN_RELAY, CLONE_ORG_RELAY } from './relayWords.js';
import { main, parseArgs, parseRemoveArgs, parseRunSummary } from './sandforge-clone';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';
import {
  writePathOrderDefects,
  type WritePathStep,
} from '../src/modules/checkpoint/beforeRunCheckpoint.js';

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const ACCOUNT = '001000000000001AAA';
const CONTACT = '003000000000001AAA';
const WELCOME_VERSION = '301000000000001AAA';

/** A clone of an account from SRC to TGT, with `extra` flags. */
function argv(...extra: string[]): string[] {
  return [
    'node',
    'sandforge-clone.ts',
    '--record',
    ACCOUNT,
    '--source',
    'SRC',
    '--target',
    'TGT',
    ...extra,
  ];
}

/** An object as both fake orgs describe it. */
function object(
  name: string,
  keyPrefix: string,
  fields: Array<Record<string, unknown>>,
  childRelationships: Array<Record<string, unknown>> = [],
): DescribeSObjectResult {
  return {
    name,
    keyPrefix,
    createable: true,
    recordTypeInfos: [],
    childRelationships,
    fields: [
      { name: 'Id', type: 'id', createable: false, nillable: false },
      ...fields.map((f) => ({ type: 'string', createable: true, nillable: true, ...f })),
    ].map((f) => ({ referenceTo: [], relationshipName: null, cascadeDelete: false, ...f })),
  } as unknown as DescribeSObjectResult;
}

const DESCRIBES: Record<string, DescribeSObjectResult> = {
  Account: object(
    'Account',
    '001',
    [{ name: 'Name' }],
    [{ childSObject: 'Contact', field: 'AccountId', relationshipName: 'Contacts' }],
  ),
  Contact: object('Contact', '003', [
    { name: 'LastName' },
    { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
  ]),
};

const ROWS: Record<string, FakeRow[]> = {
  Account: [{ Id: ACCOUNT, Name: 'Example' }],
  Contact: [{ Id: CONTACT, LastName: 'Key', AccountId: ACCOUNT }],
};

/** A flow of the target that starts after a contact is created, unless its creator holds `Load_Data`. */
const WELCOME_FLOW = {
  ApiName: 'Contact_Welcome',
  Label: 'Contact welcome',
  TriggerType: 'RecordAfterSave',
  RecordTriggerType: 'Create',
  TriggerObjectOrEvent: { QualifiedApiName: 'Contact' },
  ActiveVersionId: WELCOME_VERSION,
};

/** A flow of the target that starts after a contact is updated, unless its writer holds `Load_Data`. */
const SYNC_FLOW = {
  ApiName: 'Contact_Sync',
  Label: 'Contact sync',
  TriggerType: 'RecordAfterSave',
  RecordTriggerType: 'Update',
  TriggerObjectOrEvent: { QualifiedApiName: 'Contact' },
  ActiveVersionId: '301000000000002AAA',
};

/**
 * An org holding an account and its contact. Its automation is the target's
 * welcome flow, or none, with `moreFlows`, and, unless told, a duplicate rule
 * on contacts; the custom permission `Load_Data` is held by `permissionSets`,
 * none unless told. What it is asked over each API is recorded, with the
 * headers each write sent, a refusal of the flows can be set, and what its
 * limits say.
 */
function fakeOrg({
  refuseFlows,
  noFlows = false,
  moreFlows = [],
  permissionSets = [],
  limits = {},
  duplicateRules = [
    { DeveloperName: 'Contact_Rule', MasterLabel: 'Contact rule', SobjectType: 'Contact' },
  ],
  validationRules = [],
  ruleFormula = 'AND(NOT($Permission.Load_Data), ISBLANK(LastName))',
  ruleFormulas = {},
  rows = ROWS,
  alsoGranted = [],
  duplicateActions = {},
  flowActions = [],
  describes = DESCRIBES,
  deliverability = 'closed',
  unbypassed = [],
  hidden = [],
  changeMembers = [],
  triggers = [],
}: {
  /** The objects selected for Change Data Capture, as `PlatformEventChannelMember` lists them. */
  changeMembers?: Array<Record<string, unknown>>;
  /** Its active Apex triggers, as `ApexTrigger` lists them over the Tooling API. */
  triggers?: Array<Record<string, unknown>>;
  /** The flow versions whose start condition tests no permission: no bypass keeps them quiet. */
  unbypassed?: string[];
  /** The flow versions a managed package hides: given by their id, emptied of all they do. */
  hidden?: string[];
  /**
   * What its anonymous Apex answers of its emails: All email, a closed org,
   * or any other exception, in its words. Closed unless told: what fires
   * sends nothing out, and only the tests of the gate hear of it.
   */
  deliverability?: 'all' | 'closed' | (string & {});
  /** The formula of each validation rule, as its metadata gives it. */
  ruleFormula?: string;
  /** The formula of some of them, by id, in place of `ruleFormula`. */
  ruleFormulas?: Record<string, string>;
  /** The rows it answers its queries from: an account and its contact, unless told. */
  rows?: Record<string, FakeRow[]>;
  /** The custom permissions every set of `permissionSets` grants beside `Load_Data`. */
  alsoGranted?: Array<{ id: string; name: string }>;
  /** What it describes of each object: the objects both orgs have, unless told. */
  describes?: Record<string, DescribeSObjectResult>;
  refuseFlows?: Error;
  noFlows?: boolean;
  moreFlows?: Array<Record<string, unknown>>;
  /** The actions of its flows, as their metadata lists them under `actionCalls`. */
  flowActions?: Array<Record<string, unknown>>;
  /** The permission sets that include `Load_Data`: their API names, and what each grants. */
  permissionSets?: Array<{ name: string; grants: number }>;
  limits?: unknown;
  duplicateRules?: Array<Record<string, unknown>>;
  /** Its active validation rules, each with a formula a permission keeps quiet. */
  validationRules?: Array<Record<string, unknown>>;
  /** What its duplicate rules do on insert, by full name, as the Metadata API reads them. */
  duplicateActions?: Record<string, Record<string, unknown>>;
} = {}) {
  const regular: string[] = [];
  const tooling: string[] = [];
  /** The size of each Tooling composite the read sent. */
  const composites: number[] = [];
  /** What the read retrieved by id, `<object>/<id>`. */
  const retrieved: string[] = [];
  const written: string[] = [];
  /** Every line of anonymous Apex it was asked to run. */
  const anonymous: string[] = [];
  const headers: Array<Record<string, string> | undefined> = [];
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  /** What a flow version's metadata holds: a start a permission keeps quiet, and its actions. */
  const flowMetadata = {
    start: { filterFormula: 'NOT({!$Permission.Load_Data})' },
    ...(flowActions.length > 0 ? { actionCalls: flowActions } : {}),
  };
  const conn = {
    sobject: (name: string) => ({
      describe: async () => describes[name],
      create: async (records: unknown[], options?: { headers?: Record<string, string> }) => {
        written.push(name);
        headers.push(options?.headers);
        return records.map((_, i) => ({
          id: `${describes[name].keyPrefix}00000000090${i}AAA`,
          success: true,
          errors: [],
        }));
      },
    }),
    describe$: async (name: string) => describes[name],
    describeGlobal: async () => ({
      sobjects: Object.values(describes).map(({ name, keyPrefix }) => ({ name, keyPrefix })),
    }),
    query: async (soql: string) => {
      regular.push(soql);
      if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
        return page([{ Id: '00D000000000002AAA', IsSandbox: true }]);
      }
      if (soql.includes(" ProcessType = 'Workflow'")) return page([]);
      if (soql.includes(' FROM FlowDefinitionView ')) {
        if (refuseFlows) throw refuseFlows;
        return page([...(noFlows ? [] : [WELCOME_FLOW]), ...moreFlows]);
      }
      if (soql.includes(' FROM DuplicateRule ')) return page(duplicateRules);
      if (soql.includes(' FROM UserSetupEntityAccess ')) return page([]);
      if (soql.includes(' FROM CustomPermission WHERE Id IN ')) {
        return page(
          alsoGranted.map(({ id, name }) => ({
            Id: id,
            DeveloperName: name,
            NamespacePrefix: null,
          })),
        );
      }
      if (soql.includes(' FROM CustomPermission ')) {
        return page([
          { Id: '0CP000000000001AAA', DeveloperName: 'Load_Data', NamespacePrefix: null },
        ]);
      }
      // What each set grants: Load_Data, and what else it is told to.
      if (soql.includes(" WHERE SetupEntityType = 'CustomPermission' AND ParentId IN ")) {
        return page(
          permissionSets.flatMap((_set, i) =>
            ['0CP000000000001AAA', ...alsoGranted.map(({ id }) => id)].map((SetupEntityId) => ({
              SetupEntityId,
              ParentId: `0PS00000000000${i}AAA`,
            })),
          ),
        );
      }
      if (soql.includes(" WHERE SetupEntityType = 'CustomPermission' ")) {
        return page(
          permissionSets.map(({ name }, i) => ({
            SetupEntityId: '0CP000000000001AAA',
            ParentId: `0PS00000000000${i}AAA`,
            Parent: { Name: name, Label: name, NamespacePrefix: null },
          })),
        );
      }
      if (/ FROM (SetupEntityAccess|ObjectPermissions) WHERE ParentId IN /.test(soql)) {
        const objects = soql.includes('FROM ObjectPermissions');
        return page(
          permissionSets.map(({ grants }, i) => ({
            ParentId: `0PS00000000000${i}AAA`,
            n: objects ? 0 : grants,
          })),
        );
      }
      const counted = /^SELECT COUNT\(\) FROM (\w+)$/.exec(soql);
      if (counted) return { totalSize: (rows[counted[1]] ?? []).length, done: true, records: [] };
      if (soql.includes(' FROM RecordType ')) return page([]);
      return page(selectRows(rows, soql));
    },
    queryMore: async () => page([]),
    tooling: {
      query: async (soql: string) => {
        tooling.push(soql);
        if (soql.includes(' FROM ApexTrigger ')) return page(triggers);
        if (soql.includes(' FROM WorkflowRule')) return page([]);
        if (soql.includes(' FROM PlatformEventChannelMember')) return page(changeMembers);
        if (soql.includes(' FROM ValidationRule WHERE Active = true')) return page(validationRules);
        if (soql.includes(' FROM ValidationRule WHERE Id ')) {
          return page([{ Metadata: { errorConditionFormula: ruleFormula } }]);
        }
        return page([{ Metadata: flowMetadata }]);
      },
      queryMore: async () => page([]),
    },
    request: async (request: unknown) => {
      const url = typeof request === 'string' ? request : (request as { url?: string }).url;
      if (url === '/tooling/composite') {
        // Each query of the composite answered as the Tooling API answers it alone.
        const { compositeRequest } = JSON.parse(String((request as { body?: string }).body)) as {
          compositeRequest: Array<{ url: string; referenceId: string }>;
        };
        composites.push(compositeRequest.length);
        return {
          compositeResponse: await Promise.all(
            compositeRequest.map(async (sub) => {
              // A validation rule retrieved by id comes whole, its formula with it.
              const ruleId = /\/tooling\/sobjects\/ValidationRule\/(\w+)$/.exec(sub.url)?.[1];
              if (ruleId) {
                retrieved.push(`ValidationRule/${ruleId}`);
                return {
                  referenceId: sub.referenceId,
                  httpStatusCode: 200,
                  body: {
                    Id: ruleId,
                    Metadata: { errorConditionFormula: ruleFormulas[ruleId] ?? ruleFormula },
                  },
                };
              }
              // A flow version retrieved by id comes whole, its metadata with it.
              const version = /\/tooling\/sobjects\/Flow\/(\w+)$/.exec(sub.url)?.[1];
              if (version) {
                retrieved.push(`Flow/${version}`);
                return {
                  referenceId: sub.referenceId,
                  httpStatusCode: 200,
                  body: {
                    Id: version,
                    Metadata: hidden.includes(version)
                      ? HIDDEN_METADATA
                      : unbypassed.includes(version)
                        ? { ...flowMetadata, start: {} }
                        : flowMetadata,
                  },
                };
              }
              return {
                referenceId: sub.referenceId,
                httpStatusCode: 200,
                body: await conn.tooling.query(
                  decodeURIComponent(new URL(sub.url, 'https://x').searchParams.get('q') ?? ''),
                ),
              };
            }),
          ),
        };
      }
      if (url?.startsWith('/tooling/executeAnonymous')) {
        anonymous.push(url);
        return deliverability === 'all'
          ? { compiled: true, success: true }
          : deliverability === 'closed'
            ? { compiled: true, success: false, exceptionMessage: EMAIL_NOT_PERMITTED }
            : { compiled: true, success: false, exceptionMessage: deliverability };
      }
      if (url?.includes('UserPermissionAccess')) {
        return { records: [{ PermissionsEmailSingle: true }] };
      }
      return url === '/limits' ? limits : {};
    },
    metadata: {
      read: async (_type: string, fullNames: string[]) =>
        fullNames.map((fullName) => ({ fullName, ...duplicateActions[fullName] })),
    },
  };
  return {
    conn: conn as unknown as Connection,
    regular,
    tooling,
    composites,
    retrieved,
    written,
    anonymous,
    headers,
  };
}

describe('sandforge-clone target automation', () => {
  let printed: string[];
  let errored: string[];
  let stdout: string;
  let stderr: string;
  let orgs: { SRC: ReturnType<typeof fakeOrg>; TGT: ReturnType<typeof fakeOrg> };

  /** Both fake orgs answering for the aliases of `argv`. */
  function withOrgs(target = fakeOrg(), source = fakeOrg()): void {
    orgs = { SRC: source, TGT: target };
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias as keyof typeof orgs].conn);
  }

  /** Run the command; the exit code it stopped on, if it stopped on one. */
  async function run(args: string[]): Promise<number | undefined> {
    try {
      await main(args);
      return undefined;
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
  }

  beforeEach(() => {
    printed = [];
    errored = [];
    stdout = '';
    stderr = '';
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      printed.push(String(line));
    });
    vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
      errored.push(String(line));
    });
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr += String(chunk);
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('says what the target runs on the objects it writes, and the permission that keeps a flow quiet, before it writes', async () => {
    withOrgs();

    expect(await run(argv('--skip-preflight', '--accept-automation'))).toBeUndefined();

    const said = printed.indexOf(
      'target automation: what TGT runs on the 2 object(s) the run may write',
    );
    expect(said).toBeGreaterThan(-1);
    expect(printed.slice(said, said + 7)).toEqual([
      'target automation: what TGT runs on the 2 object(s) the run may write',
      '  Contact',
      '    on insert: flow "Contact welcome" (after save; not for a user with Load_Data (not held))',
      '    duplicate rules: "Contact rule": the run saves a record a rule only alerts on; a rule that blocks still refuses it',
      '  bypass: assign Load_Data to the user the run writes as, and the flows whose start condition excludes them stay quiet; --mute-automation assigns them for the run alone, and takes them back as it ends',
      '    Load_Data: no permission set of TGT holds it: an admin creates one that includes it',
      // Flows, triggers, processes, workflow rules and duplicate rules; what
      // Change Data Capture publishes; the start condition; the permissions
      // of the user the run writes as; the custom permission it does not
      // hold, and the permission sets that hold it: none.
      '  read in 14 request(s) to TGT',
    ]);
    // Said before the run read a row, and before it wrote one.
    expect(said).toBeLessThan(printed.indexOf('record-type mapping…'));
    expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
  });

  it('says before its rows are read that it may write an object, and once they are that it has no record', async () => {
    // The table of the source holds a contact, of an account the clone leaves:
    // "the 2 object(s) the run writes" counted it, and the run wrote one.
    const elsewhere = {
      Account: [...ROWS['Account'], { Id: '001000000000002AAA', Name: 'Another' }],
      Contact: [{ Id: CONTACT, LastName: 'Key', AccountId: '001000000000002AAA' }],
    };
    withOrgs(fakeOrg(), fakeOrg({ rows: elsewhere }));

    await run(argv('--dry-run', '--skip-preflight'));

    const said = printed.indexOf(
      'target automation: what TGT runs on the 2 object(s) the run may write',
    );
    expect(said).toBeGreaterThan(-1);
    const without =
      '  of the 2 object(s) the run may write, 1 has a record to write and 1 has none: Contact';
    expect(printed.indexOf(without)).toBeGreaterThan(
      printed.findIndex((line) => line.startsWith('write gate: 1 record(s) to write to TGT')),
    );
    expect(printed.findIndex((line) => line.startsWith('write gate: '))).toBeGreaterThan(said);
  });

  it('has no such line when each object it may write has a record', async () => {
    withOrgs();

    await run(argv('--dry-run', '--skip-preflight'));

    expect(printed.some((line) => line.startsWith('write gate: 2 record(s)'))).toBe(true);
    expect(printed.join('\n')).not.toContain('has none');
  });

  it('names the bypass to assign without the mute to the reader of an environment, whose apply mutes nothing', async () => {
    // Relayed by an apply, the line went on "--mute-automation assigns them",
    // a flag no environment takes: its runs never mute.
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env apply');
    try {
      withOrgs();

      expect(await run(argv('--dry-run', '--skip-preflight'))).toBe(1);

      expect(printed).toContain(
        '  bypass: assign Load_Data to the user the run writes as, and the flows whose start ' +
          'condition excludes them stay quiet',
      );
      expect(printed.join('\n')).not.toContain('--mute-automation');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('reads it from the target alone: its flows and rules over the regular API, its triggers, workflow rules and start conditions over the Tooling API', async () => {
    withOrgs();

    expect(await run(argv('--dry-run', '--skip-preflight'))).toBe(1);

    expect(
      orgs.TGT.regular.filter((soql) => soql.includes(' FROM FlowDefinitionView ')),
    ).toHaveLength(2);
    // Then the read of the target's gaps, which asks its validation rules there.
    expect(orgs.TGT.tooling.map((soql) => /FROM (\w+)/.exec(soql)?.[1])).toEqual([
      'ApexTrigger',
      'WorkflowRule',
      'PlatformEventChannelMember',
      'ValidationRule',
    ]);
    // The flow version retrieved by id in a Tooling composite, as many as one holds.
    expect(orgs.TGT.retrieved).toEqual([`Flow/${WELCOME_VERSION}`]);
    expect(orgs.TGT.composites).toEqual([1]);
    expect(orgs.SRC.tooling).toEqual([]);
    expect(orgs.SRC.regular.some((soql) => soql.includes(' FROM FlowDefinitionView '))).toBe(false);
  });

  it("keeps the target's assignment rules off on every write, and applies them when asked", async () => {
    // The fake target runs a flow on insert: a real run goes on only when told to.
    withOrgs();
    expect(await run(argv('--skip-preflight', '--accept-automation'))).toBeUndefined();
    const FORGE_DUPLICATE_RULES = 'allowSave=true; includeRecordDetails=true';
    expect(orgs.TGT.headers).toEqual([
      { 'Sforce-Duplicate-Rule-Header': FORGE_DUPLICATE_RULES, 'Sforce-Auto-Assign': 'FALSE' },
      { 'Sforce-Duplicate-Rule-Header': FORGE_DUPLICATE_RULES, 'Sforce-Auto-Assign': 'FALSE' },
    ]);

    withOrgs();
    expect(
      await run(argv('--skip-preflight', '--accept-automation', '--apply-assignment-rules')),
    ).toBeUndefined();
    expect(orgs.TGT.headers.map((sent) => sent?.['Sforce-Auto-Assign'])).toEqual(['TRUE', 'TRUE']);
    expect(printed).toContain('\nexecuting… (REAL, ASSIGNMENT-RULES)');
  });

  it('says on a dry run what Change Data Capture publishes as it writes and what subscribes to it, and gives it in --json under targetAutomation', async () => {
    withOrgs(
      fakeOrg({
        changeMembers: [{ SelectedEntity: 'ContactChangeEvent', EventChannel: 'ChangeEvents' }],
        triggers: [
          {
            Name: 'ContactCdc',
            NamespacePrefix: null,
            TableEnumOrId: 'ContactChangeEvent',
            EntityDefinition: { QualifiedApiName: 'ContactChangeEvent' },
            UsageAfterInsert: true,
          },
        ],
      }),
    );

    expect(await run(argv('--dry-run', '--skip-preflight', '--json'))).toBe(1);

    expect(errored).toContain(
      '  change data capture: TGT publishes a change event as a record of Contact is created, ' +
        'updated, deleted or undeleted, whoever writes it: what subscribes to them outside TGT ' +
        'may receive this run’s, and no permission set keeps them in',
    );
    expect(errored).toContain(
      '  change data capture: what subscribes to them in TGT: Apex trigger ContactCdc on ' +
        'ContactChangeEvent; each may run once the write is committed, as the Automated Process ' +
        'user, which the mute does not reach',
    );
    const summary = JSON.parse(stdout) as {
      targetAutomation: { changeEvents?: unknown; objects: unknown[] };
    };
    expect(summary.targetAutomation.changeEvents).toEqual({
      published: ['Contact'],
      subscribers: [
        {
          objectApiName: 'Contact',
          kind: 'trigger',
          name: 'ContactCdc',
          event: 'ContactChangeEvent',
        },
      ],
    });
    // The change event's trigger is no trigger of the contact: it runs out of the save.
    expect(errored.join('\n')).not.toContain('Apex trigger ContactCdc (');
  });

  it('prints the summary on stderr in --json mode, and gives it under targetAutomation', async () => {
    withOrgs();

    expect(await run(argv('--dry-run', '--skip-preflight', '--json'))).toBe(1);

    expect(printed).toEqual([]);
    expect(errored).toContain(
      '    on insert: flow "Contact welcome" (after save; not for a user with Load_Data (not held))',
    );
    const summary = JSON.parse(stdout) as {
      applyAssignmentRules: boolean;
      targetAutomation: Record<string, unknown>;
    };
    expect(summary.applyAssignmentRules).toBe(false);
    expect(summary.targetAutomation).toEqual({
      objectsRead: ['Account', 'Contact'],
      objects: [
        {
          objectApiName: 'Contact',
          flows: [
            {
              apiName: 'Contact_Welcome',
              label: 'Contact welcome',
              timing: 'afterSave',
              startsOn: 'create',
              condition: 'read',
              permissions: [{ name: 'Load_Data', bypass: true, held: false }],
              paths: [],
              messages: [],
              switches: [],
            },
          ],
          triggers: [],
          processes: [],
          workflowRules: [],
          assignmentRules: [],
          duplicateRules: [{ name: 'Contact rule', developerName: 'Contact_Rule' }],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 1500,
      definitionsNotRead: 0,
      definitionsBound: 500,
      bypassGrants: [{ permission: 'Load_Data', permissionSets: [] }],
      requests: 14,
    });
  });

  /** A target that refuses its flows to the user the run reads as. */
  const flowsRefused = () =>
    fakeOrg({
      refuseFlows: Object.assign(new Error('insufficient access rights on object id'), {
        name: 'INSUFFICIENT_ACCESS',
        errorCode: 'INSUFFICIENT_ACCESS',
      }),
      duplicateRules: [],
    });

  it('says what it could not read, and goes on when told to', async () => {
    withOrgs(flowsRefused());

    expect(await run(argv('--skip-preflight', '--accept-automation'))).toBeUndefined();

    expect(printed).toContain(
      '  the flows could not be read: INSUFFICIENT_ACCESS: insufficient access rights on object id',
    );
    expect(printed).toContain('  nothing found in what could be read');
    expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
  });

  it('writes nothing when a flow of the target fires on insert, naming it, unless told to go on', async () => {
    // It printed the flow, then wrote anyway, and the flow ran on each record.
    withOrgs();

    expect(await run(argv('--skip-preflight'))).toBe(1);

    expect(stderr).toBe(
      'refused (AUTOMATION_NOT_ACCEPTED): TGT runs automation on the records this clone ' +
        'inserts: Contact: flow "Contact welcome". ' +
        'No permission set of TGT holds Load_Data: an admin creates one that includes it, and ' +
        'assigns it to the user the clone writes as. Nothing was written. Add ' +
        '--accept-automation to clone all the same, or turn that automation off in TGT first.\n',
    );
    expect(orgs.TGT.written).toEqual([]);
  });

  describe('on an object the clone may write no record of', () => {
    /** A flow of the target that starts after an account is created. */
    const ACCOUNT_FLOW = {
      ...WELCOME_FLOW,
      ApiName: 'Account_Welcome',
      Label: 'Account welcome',
      TriggerObjectOrEvent: { QualifiedApiName: 'Account' },
    };
    /** Its welcome flow emails each contact, on an org that delivers its emails. */
    const sending = (describes = DESCRIBES) =>
      fakeOrg({
        describes,
        flowActions: [{ name: 'Alert', label: 'Alert', actionType: 'emailAlert' }],
        limits: {
          DataStorageMB: { Max: 200, Remaining: 150 },
          DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
          SingleEmail: { Max: 15, Remaining: 15 },
          DailyWorkflowEmails: { Max: 500, Remaining: 500 },
        },
        deliverability: 'all',
      });
    /** Whether a row of the source was read: discovery counts them only. */
    const readRows = (): boolean =>
      orgs.SRC.regular.some((soql) => /^SELECT (?!COUNT\(\)).* FROM Contact\b/.test(soql));
    const contacts = ROWS.Contact;
    /** The account has no contact: the source holds one of another account. */
    const withoutContact = (): void => {
      ROWS.Contact = [
        { Id: '003000000000009AAA', LastName: 'Other', AccountId: '001000000000009AAA' },
      ];
    };

    afterEach(() => {
      ROWS.Contact = contacts;
    });

    it('writes a record whose clone holds none of them, whatever fires on them, without being told to', async () => {
      // Refused for the flows of the contacts, a clone of one lead had
      // --accept-automation as its only way through.
      withoutContact();
      withOrgs(sending());

      expect(await run(argv('--skip-preflight'))).toBeUndefined();

      expect(stderr).toBe('');
      expect(orgs.TGT.written).toEqual(['Account']);
      expect(printed).toContain(
        '  what runs above is on objects this clone may write no record of (Contact): it reads ' +
          'its rows first, and is refused without --accept-automation and --accept-emails, ' +
          'nothing written, only when it holds a record of one',
      );
    });

    it('is refused for the session the target stopped taking, before what it could not be asked about', async () => {
      // A flow of the root itself: refused before a row is read, no read after
      // the emails' fails the run on the session's own words.
      withOrgs(
        fakeOrg({
          moreFlows: [ACCOUNT_FLOW],
          flowActions: [{ name: 'Alert', label: 'Alert', actionType: 'emailAlert' }],
          deliverability: 'all',
        }),
      );
      orgs.TGT.conn = endingSession(orgs.TGT.conn, (call) => call.includes('executeAnonymous'));
      onTestFinished(forgetRefusedSessions);

      expect(await run(argv('--skip-preflight', '--accept-automation', '--json'))).toBe(1);

      expect(orgs.TGT.written).toEqual([]);
      const answer = JSON.parse(stdout) as {
        refused: { code: string; message: string };
        alsoRefused?: Array<{ code: string }>;
      };
      expect(answer.refused).toEqual({
        code: 'SESSION_REFUSED',
        message: expect.stringContaining('sf org login web --alias TGT') as string,
      });
      expect(answer.alsoRefused?.map(({ code }) => code)).toEqual(['EMAILS_NOT_ACCEPTED']);
      expect(stderr).toMatch(/^refused \(SESSION_REFUSED\): TGT stopped taking /);
    });

    it('refuses it once its rows hold one, both refusals at once, nothing written', async () => {
      withOrgs(sending());

      expect(await run(argv('--skip-preflight', '--json'))).toBe(1);

      expect(readRows()).toBe(true);
      expect(orgs.TGT.written).toEqual([]);
      const answer = JSON.parse(stdout) as {
        refused: { code: string; message: string };
        alsoRefused: Array<{ code: string; message: string }>;
      };
      expect([answer.refused, ...answer.alsoRefused].map(({ code }) => code)).toEqual([
        'AUTOMATION_NOT_ACCEPTED',
        'EMAILS_NOT_ACCEPTED',
      ]);
      // Said once, whichever of its gates refuses the run.
      for (const { message } of [answer.refused, ...answer.alsoRefused]) {
        expect(message.match(/Nothing was written\./g)).toHaveLength(1);
      }
    });

    it('refuses it when --expand-orphans would copy one as a missing parent, before it writes any row', async () => {
      // A filter keeps every contact out, and a visit of the account cannot be
      // written without the contact it is about: the clone copies that contact
      // as it writes the visit, past the gate that asks what contacts start.
      const describes = {
        ...DESCRIBES,
        Account: object(
          'Account',
          '001',
          [{ name: 'Name' }],
          [
            { childSObject: 'Contact', field: 'AccountId', relationshipName: 'Contacts' },
            { childSObject: 'Visit__c', field: 'Account__c', relationshipName: 'Visits__r' },
          ],
        ),
        Visit__c: object('Visit__c', 'a00', [
          { name: 'Account__c', type: 'reference', referenceTo: ['Account'], nillable: false },
          { name: 'About__c', type: 'reference', referenceTo: ['Contact'], nillable: false },
        ]),
      };
      ROWS.Visit__c = [{ Id: 'a00000000000001AAA', Account__c: ACCOUNT, About__c: CONTACT }];
      const visiting = (...extra: string[]): string[] => {
        withOrgs(fakeOrg({ describes }), fakeOrg({ describes }));
        stdout = '';
        const filter = "Contact=LastName = 'Nobody'";
        return argv('--skip-preflight', '--filter', filter, '--expand-orphans', ...extra);
      };
      try {
        expect(await run(visiting())).toBe(1);
        expect(stderr).toContain('refused (AUTOMATION_NOT_ACCEPTED)');
        expect(stderr).toContain('Contact welcome');
        expect(orgs.TGT.written).toEqual([]);
        expect(printed).toContain(
          '  what runs above is on objects this clone may write no record of (Contact): it reads ' +
            'its rows first, and is refused without --accept-automation, nothing written, only ' +
            'when it holds a record of one, or may copy one as a missing parent',
        );

        // A dry run says it, and the option the refusal names lets it through.
        expect(await run(visiting('--dry-run', '--json'))).toBe(1);
        expect(JSON.parse(stdout)).toMatchObject({
          wouldBeRefusedCodes: ['AUTOMATION_NOT_ACCEPTED'],
        });
        expect(await run(visiting('--accept-automation'))).toBeUndefined();
        expect(orgs.TGT.written).toEqual(['Account', 'Contact', 'Visit__c']);
      } finally {
        delete ROWS.Visit__c;
      }
    });

    describe('of an object outside the graph, which a row it writes cannot do without', () => {
      const child = (childSObject: string, field: string, relationshipName: string) => ({
        childSObject,
        field,
        relationshipName,
      });
      const lookupAt = (name: string, ...referenceTo: string[]) => ({
        name,
        type: 'reference',
        referenceTo,
        nillable: false,
      });
      /** An account with visits, each of a contact: at the depth asked, no contact is in the graph. */
      const describesOf = (about: ReturnType<typeof lookupAt>) => ({
        ...DESCRIBES,
        Account: object(
          'Account',
          '001',
          [{ name: 'Name' }],
          [child('Visit__c', 'Account__c', 'Visits__r')],
        ),
        Visit__c: object('Visit__c', 'a00', [lookupAt('Account__c', 'Account'), about]),
      });
      const CONTACT_ONLY = lookupAt('About__c', 'Contact');
      /** How many times the flows of an org were read. */
      const flowReads = ({ regular }: Pick<ReturnType<typeof fakeOrg>, 'regular'>): number =>
        regular.filter((soql) => soql.includes("TriggerType IN ('RecordBeforeSave'")).length;
      const cloning = (...extra: string[]): string[] =>
        argv('--skip-preflight', '--depth', 'direct', ...extra);
      const visiting = (about: ReturnType<typeof lookupAt>, ...extra: string[]): string[] => {
        const describes = describesOf(about);
        withOrgs(fakeOrg({ describes }), fakeOrg({ describes }));
        stderr = '';
        stdout = '';
        return cloning(...extra);
      };

      beforeEach(() => {
        ROWS.Visit__c = [{ Id: 'a00000000000001AAA', Account__c: ACCOUNT, About__c: CONTACT }];
      });
      afterEach(() => {
        delete ROWS.Visit__c;
      });

      it('refuses the run for what starts on that parent, before it writes any row', async () => {
        expect(await run(visiting(CONTACT_ONLY))).toBe(1);

        expect(stderr).toContain('refused (AUTOMATION_NOT_ACCEPTED)');
        expect(stderr).toContain('Contact welcome');
        expect(orgs.TGT.written).toEqual([]);
        // It says it writes them too, which the list of what it copies did not.
        expect(printed).toContain(
          'target automation: what TGT runs on Contact, AccountContactRelation, not among the ' +
            'objects above and written with the records this clone copies',
        );

        expect(await run(visiting(CONTACT_ONLY, '--accept-automation'))).toBeUndefined();
        expect(orgs.TGT.written).toEqual(['Account', 'Contact', 'Visit__c']);
      });

      it('names what goes with the last objects its depth reaches, in its lines and with --json, and what brings it', async () => {
        ROWS.Case = [{ Id: '500000000000001AAA', AccountId: ACCOUNT }];
        ROWS.CaseComment = ['1', '2'].map((n) => ({
          Id: `00a00000000000${n}AAA`,
          ParentId: '500000000000001AAA',
        }));
        const withComments = {
          ...DESCRIBES,
          Account: object('Account', '001', [{ name: 'Name' }], [child('Case', 'AccountId', '')]),
          Case: object(
            'Case',
            '500',
            [{ ...lookupAt('AccountId', 'Account'), nillable: true }],
            [child('CaseComment', 'ParentId', '')],
          ),
        };
        const said =
          '2 CaseComment records of the Case records cloned were left out: the graph of this ' +
          'clone stops before CaseComment. A clone 2 levels deep brings them.';
        try {
          const both = () =>
            withOrgs(fakeOrg({ describes: withComments }), fakeOrg({ describes: withComments }));
          for (const extra of [['--dry-run'], []]) {
            both();
            printed = [];
            expect(await run(cloning(...extra))).toBeUndefined();
            expect(printed.join('\n')).toContain(said);

            both();
            stdout = '';
            expect(await run(cloning('--json', ...extra))).toBeUndefined();
            expect(JSON.parse(stdout).result.errors).toEqual([
              expect.objectContaining({
                objectApiName: 'CaseComment',
                stage: 'scope',
                failedCount: 0,
                samples: [expect.objectContaining({ messages: [said] })],
              }),
            ]);
          }
        } finally {
          delete ROWS.Case;
          delete ROWS.CaseComment;
        }
      });

      it('says what of that parent may refuse taking the run back, which it had not found before', async () => {
        const describes = describesOf(CONTACT_ONLY);
        const deleting = {
          Name: 'KeepContacts',
          NamespacePrefix: null,
          TableEnumOrId: 'Contact',
          EntityDefinition: { QualifiedApiName: 'Contact' },
          UsageBeforeDelete: true,
        };
        withOrgs(fakeOrg({ describes, triggers: [deleting] }), fakeOrg({ describes }));

        expect(await run(cloning('--accept-automation'))).toBeUndefined();
        const said = printed.filter((line) => line.startsWith('reversibility:'));
        expect(said[0]).toContain('nothing found in TGT');
        expect(said[1]).toContain('may be refused in TGT');
        expect(printed.some((line) => line.includes('KeepContacts'))).toBe(true);
      });

      it('refuses it for the emails of that parent too, whose automation was accepted', async () => {
        const describes = describesOf(CONTACT_ONLY);
        withOrgs(sending(describes), fakeOrg({ describes }));

        expect(await run(cloning('--accept-automation'))).toBe(1);
        expect(stderr).toContain('refused (EMAILS_NOT_ACCEPTED)');
        expect(orgs.TGT.written).toEqual([]);

        withOrgs(sending(describes), fakeOrg({ describes }));
        expect(await run(cloning('--accept-automation', '--accept-emails'))).toBeUndefined();
        expect(orgs.TGT.written).toEqual(['Account', 'Contact', 'Visit__c']);
      });

      it('mutes what starts on that parent, planned again before the lease is taken', async () => {
        const describes = describesOf(CONTACT_ONLY);
        const { target, perms, events } = mutableTarget({}, describes);
        withOrgs(target, fakeOrg({ describes }));

        expect(await run(cloning('--mute-automation'))).toBeUndefined();
        expect(events).toEqual([
          'assignment insert',
          'write Account',
          'write Contact',
          'write Visit__c',
          'assignment delete',
        ]);
        expect(perms.assignments()).toEqual([]);
      });

      it('refuses it when what starts on that parent could not be read', async () => {
        const describes = describesOf(CONTACT_ONLY);
        const target = fakeOrg({ describes });
        const { query } = target.conn;
        Object.assign(target.conn, {
          // The read made before the rows is answered, the one made for them is not.
          query: async (soql: string) => {
            const page = await query(soql);
            if (flowReads(target) > 1) throw new Error('QUERY_TIMEOUT');
            return page;
          },
        });
        withOrgs(target, fakeOrg({ describes }));

        expect(await run(cloning())).toBe(1);
        expect(stderr).toContain('refused (AUTOMATION_NOT_ACCEPTED)');
        expect(stderr).toContain('QUERY_TIMEOUT');
        expect(target.written).toEqual([]);
      });

      it('says it on a dry run, which gives what it read of that parent under targetAutomation', async () => {
        expect(await run(visiting(CONTACT_ONLY, '--dry-run', '--json'))).toBe(1);
        const answer = JSON.parse(stdout) as {
          wouldBeRefusedCodes: string[];
          targetAutomation: { objects: Array<{ objectApiName: string }> };
        };
        expect(answer.wouldBeRefusedCodes).toEqual(['AUTOMATION_NOT_ACCEPTED']);
        expect(answer.targetAutomation.objects.map((o) => o.objectApiName)).toContain('Contact');
      });

      it('refuses a rehearsal that would send one, before it sends anything', async () => {
        expect(await run(visiting(CONTACT_ONLY, '--rehearse'))).toBe(1);
        expect(stderr).toContain('refused (AUTOMATION_NOT_ACCEPTED)');
        expect(stderr).toContain('Contact welcome');
      });

      it('asks nothing when no row names one', async () => {
        ROWS.Visit__c = [];
        expect(await run(visiting(CONTACT_ONLY))).toBeUndefined();
        expect(orgs.TGT.written).toEqual(['Account']);
        expect(flowReads(orgs.TGT)).toBe(1);
      });

      it('refuses it with --expand-orphans for a parent named through a lookup at several objects', async () => {
        const about = lookupAt('About__c', 'Lead', 'Contact');
        expect(await run(visiting(about, '--expand-orphans'))).toBe(1);
        expect(stderr).toContain('Contact welcome');
        expect(orgs.TGT.written).toEqual([]);
      });
    });

    it('says on a dry run what the rows decide, and no refusal when they hold none', async () => {
      withOrgs(sending());
      expect(await run(argv('--skip-preflight', '--dry-run', '--json'))).toBe(1);
      expect(JSON.parse(stdout)).toMatchObject({
        wouldBeRefusedCodes: ['AUTOMATION_NOT_ACCEPTED', 'EMAILS_NOT_ACCEPTED'],
      });

      withoutContact();
      withOrgs(sending());
      stdout = '';
      expect(await run(argv('--skip-preflight', '--dry-run', '--json'))).toBeUndefined();
      expect(JSON.parse(stdout)).not.toHaveProperty('wouldBeRefusedCodes');
    });

    it('refuses before it reads a row when something fires on the record itself, or could not be read', async () => {
      withoutContact();
      for (const target of [
        fakeOrg({ moreFlows: [ACCOUNT_FLOW] }),
        fakeOrg({ refuseFlows: new Error('INSUFFICIENT_ACCESS') }),
      ]) {
        withOrgs(target);
        stderr = '';

        expect(await run(argv('--skip-preflight'))).toBe(1);

        expect(stderr).toContain('refused (AUTOMATION_NOT_ACCEPTED)');
        expect(readRows()).toBe(false);
        expect(printed).not.toContain('record-type mapping…');
        expect(orgs.TGT.written).toEqual([]);
      }
    });

    it('refuses a rehearsal that sends one, before it sends anything, and not one that sends none', async () => {
      const composites = (target: ReturnType<typeof fakeOrg>): unknown[] => {
        const sent: unknown[] = [];
        const { request } = target.conn;
        Object.assign(target.conn, {
          request: async (asked: { url?: string }) => {
            if (asked.url === '/composite') {
              sent.push(asked);
              throw new Error('REHEARSED');
            }
            return request(asked as never);
          },
        });
        return sent;
      };
      const refused = fakeOrg();
      const sent = composites(refused);
      withOrgs(refused);

      expect(await run(argv('--skip-preflight', '--rehearse'))).toBe(1);
      expect(stderr).toContain('refused (AUTOMATION_NOT_ACCEPTED)');
      expect(sent).toEqual([]);

      withoutContact();
      const goesOn = fakeOrg();
      const sends = composites(goesOn);
      withOrgs(goesOn);
      stderr = '';

      await run(argv('--skip-preflight', '--rehearse')).catch(() => undefined);
      expect(stderr).not.toContain('AUTOMATION_NOT_ACCEPTED');
      expect(sends.length).toBeGreaterThan(0);
    });
  });

  it('writes nothing when what fires as it updates the records it inserted would run, naming it, unless told to go on', async () => {
    // With --upsert, a record the target holds is written over: an update.
    withOrgs(fakeOrg({ noFlows: true, moreFlows: [SYNC_FLOW] }));

    expect(await run(argv('--skip-preflight', '--upsert'))).toBe(1);

    expect(stderr).toContain(
      'TGT runs automation as this clone updates records it inserted (a record the target holds ' +
        'written over by --upsert): Contact: flow "Contact sync".',
    );
    expect(orgs.TGT.written).toEqual([]);

    withOrgs(fakeOrg({ noFlows: true, moreFlows: [SYNC_FLOW] }));
    expect(await run(argv('--skip-preflight', '--upsert', '--accept-automation'))).toBeUndefined();
    expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
  });

  it('asks nothing of a flow on update when the clone updates nothing', async () => {
    withOrgs(fakeOrg({ noFlows: true, moreFlows: [SYNC_FLOW] }));

    expect(await run(argv('--skip-preflight'))).toBeUndefined();

    expect(stderr).toBe('');
    expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
  });

  it('names in its refusal the smallest permission set holding the bypass, which --mute-automation assigns, and no command that assigns it by hand', async () => {
    // Run on the trap org, the refusal gave `sf org assign permset ...
    // --on-behalf-of <username>`, the user's name in clear: run, it left the
    // set assigned past the clone, outside the lease another run held.
    withOrgs(
      fakeOrg({
        permissionSets: [
          { name: 'Integration', grants: 120 },
          { name: 'Data_Load', grants: 1 },
        ],
      }),
    );
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: alias === 'TGT' ? 'loader@example.com.dev' : '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));

    expect(await run(argv('--skip-preflight'))).toBe(1);

    expect(stderr).toContain(
      'With --mute-automation, the clone assigns Data_Load to the user it writes as for the ' +
        'clone alone, under a lease, and what it keeps quiet does not fire.',
    );
    expect(printed).toContain(
      '    Load_Data: held by permission set Data_Load, the smallest; also held by Integration',
    );
    for (const said of [stderr, ...printed]) {
      expect(said).not.toContain('sf org assign permset');
      expect(said).not.toContain('loader@example.com.dev');
    }
    // Nothing was assigned, nor written.
    expect(orgs.TGT.written).toEqual([]);
  });

  it('offers no mute in its refusal once --mute-automation was given', async () => {
    withOrgs(fakeOrg({ permissionSets: [{ name: 'Data_Load', grants: 1 }] }));

    await run(argv('--skip-preflight', '--mute-automation'));

    expect(stderr).not.toContain('With --mute-automation');
  });

  it('offers no mute in its refusal to the reader of an environment, which never mutes, its lines naming the set all the same', async () => {
    // An environment's apply relayed "With --mute-automation, the clone
    // assigns ...", which neither its line nor its file takes.
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env apply');
    try {
      withOrgs(fakeOrg({ permissionSets: [{ name: 'Data_Load', grants: 1 }] }));

      expect(await run(argv('--skip-preflight'))).toBe(1);

      expect(stderr).not.toContain('With --mute-automation');
      expect(printed.join('\n')).toContain('held by permission set Data_Load');
      expect(orgs.TGT.written).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('writes nothing when it could not read what fires, unless told to go on', async () => {
    withOrgs(flowsRefused());

    expect(await run(argv('--skip-preflight'))).toBe(1);

    expect(stderr).toContain(
      'The flows of TGT could not be read (INSUFFICIENT_ACCESS: insufficient access rights on ' +
        'object id), so what fires as the clone inserts is not known. Nothing was written.',
    );
    expect(orgs.TGT.written).toEqual([]);
  });

  it('runs a dry run all the same, saying what a real run would need', async () => {
    withOrgs();

    expect(await run(argv('--skip-preflight', '--dry-run'))).toBe(1);

    expect(printed).toContainEqual(
      expect.stringContaining(
        '  a real run would be refused (AUTOMATION_NOT_ACCEPTED): TGT runs automation on the ' +
          'records this clone inserts: Contact: flow "Contact welcome".',
      ),
    );
    expect(stderr).toBe('');
    expect(orgs.TGT.written).toEqual([]);
  });

  it('writes when nothing fires on insert, without being told to', async () => {
    withOrgs(fakeOrg({ noFlows: true }));

    expect(await run(argv('--skip-preflight'))).toBeUndefined();

    expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
  });

  describe('what the target holds against the rows', () => {
    const NAME_RULE = {
      Id: '03d000000000001AAA',
      ValidationName: 'Name_Format',
      NamespacePrefix: null,
      ErrorDisplayField: 'LastName',
      ErrorMessage: 'Use capitals',
      EntityDefinition: { QualifiedApiName: 'Contact' },
    };
    /** A target running no flow, with a rule on contacts' names and a duplicate rule that blocks. */
    const withGaps = () =>
      fakeOrg({
        noFlows: true,
        validationRules: [NAME_RULE],
        duplicateActions: { 'Contact.Contact_Rule': { actionOnInsert: 'Block' } },
        limits: { DailyApiRequests: { Max: 15_000, Remaining: 14_000 } },
      });

    it('says it before a row is read, on a dry run too, from the target alone', async () => {
      withOrgs(withGaps());

      expect(await run(argv('--dry-run', '--skip-preflight'))).toBeUndefined();

      const said = printed.indexOf(
        'target gaps: what TGT holds against the rows, read from its metadata',
      );
      expect(said).toBeGreaterThan(-1);
      expect(printed.slice(said + 1, said + 7)).toEqual([
        '  Contact',
        '    warning: duplicate rule "Contact rule": blocks an insert it matches, whatever ' +
          'allowSave says: 200 rows of the object at most are linked to the record it matched, ' +
          'each only if it matched on values written as read, and the others are refused',
        '    warning: validation rule "Name_Format" on LastName: "Use capitals" (not when ' +
          '$Permission.Load_Data; a row it refuses goes again without LastName)',
        '      Load_Data: no permission set of TGT holds it: an admin creates one that includes it',
        '  info: API budget: the run takes at most about 4 call(s) (2 write(s) of 200 rows, 2 read(s)), ' +
          'counted on whole tables; 14000 of 15000 daily requests left',
        // The rules, the duplicate rules, the limits, the contact described in
        // the target, the formula, the duplicate rule's action, the
        // permissions of the user, the custom permission it does not hold and
        // the permission sets holding it: the source's describes were
        // discovery's, and the target's describe of the account, the object
        // the record is of, was read before discovery, for whether any user
        // can create it.
        '  read in 9 request(s) to TGT',
      ]);
      // The formula retrieved by id in a Tooling composite, as the flows are.
      expect(orgs.TGT.retrieved).toEqual(['ValidationRule/03d000000000001AAA']);
      expect(said).toBeLessThan(printed.indexOf('record-type mapping…'));
      expect(orgs.SRC.tooling).toEqual([]);
      expect(orgs.TGT.written).toEqual([]);
    });

    it('says under --upsert that a rule that blocks links no row upserted, by the key the rows go under', async () => {
      const describes = {
        ...DESCRIBES,
        Contact: object('Contact', '003', [
          { name: 'LastName' },
          { name: 'Legacy_Id__c', externalId: true },
          { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
        ]),
      };
      const duplicateActions = { 'Contact.Contact_Rule': { actionOnInsert: 'Block' } };
      withOrgs(
        fakeOrg({ noFlows: true, describes, duplicateActions }),
        fakeOrg({ noFlows: true, describes }),
      );

      expect(await run(argv('--dry-run', '--skip-preflight', '--upsert'))).toBeUndefined();

      const said = printed.findIndex((line) => line.includes('duplicate rule "Contact rule"'));
      expect(printed[said]).toContain(
        'whatever allowSave says: a row upserted by Legacy_Id__c is refused, never linked; ',
      );
      // The key is named once more after the gaps, where it was read before.
      const named = printed.findIndex((line) => line.startsWith('  Contact.Legacy_Id__c'));
      expect(named).toBeGreaterThan(said);
    });

    it('names under a rule the smallest permission set that keeps it quiet, and no command that assigns it by hand', async () => {
      withOrgs(
        fakeOrg({
          noFlows: true,
          validationRules: [NAME_RULE],
          permissionSets: [
            { name: 'Integration', grants: 120 },
            { name: 'Data_Load', grants: 1 },
          ],
        }),
      );
      vi.mocked(loadOrg).mockImplementation(async (alias) => ({
        alias,
        username: alias === 'TGT' ? 'loader@example.com.dev' : '',
        instanceUrl: `https://${alias.toLowerCase()}.example.com`,
        accessToken: 'token',
      }));

      expect(await run(argv('--dry-run', '--skip-preflight'))).toBeUndefined();

      const rule = printed.findIndex((line) => line.includes('validation rule "Name_Format"'));
      expect(printed[rule + 1]).toBe(
        '      Load_Data: held by permission set Data_Load, the smallest; also held by Integration',
      );
      expect(printed.join('\n')).not.toContain('loader@example.com.dev');
      // Shown, never run.
      expect(orgs.TGT.written).toEqual([]);
    });

    it('stops nothing: a real run writes all the same', async () => {
      withOrgs(withGaps());

      expect(await run(argv('--skip-preflight'))).toBeUndefined();

      expect(printed).toContain(
        'target gaps: what TGT holds against the rows, read from its metadata',
      );
      expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
    });

    it('gives them under targetGaps in --json', async () => {
      withOrgs(withGaps());

      expect(await run(argv('--dry-run', '--skip-preflight', '--json'))).toBeUndefined();

      const summary = JSON.parse(stdout) as {
        targetGaps: { gaps: Array<Record<string, unknown>>; unread: unknown[]; requests: number };
      };
      expect(summary.targetGaps.requests).toBe(9);
      expect(summary.targetGaps.unread).toEqual([]);
      expect(summary.targetGaps.gaps.map((gap) => [gap.kind, gap.severity, gap.id])).toEqual([
        ['duplicate_rule', 'warning', 'duplicate_rule|Contact|||Contact_Rule'],
        ['validation_rule', 'warning', 'validation_rule|Contact|LastName||Name_Format'],
        ['api_budget', 'info', 'api_budget|Account|||'],
      ]);
    });

    describe('a field only the target requires, which a decision of the run gives a default', () => {
      /*
       * Run for real with a --config giving such a field a default, the clone
       * said it BLOCKING — "the run does not write it" — and then applied the
       * default to every row. Review shows the same gap decided.
       */
      const REQUIRED_WORDS =
        'required field Region__c (string): only the target requires it, and the run does not ' +
        'write it (the source has no such field): every row is refused unless it is given a value';
      /** The target's accounts require a region the source's do not have. */
      const regionRequired = (): ReturnType<typeof fakeOrg> =>
        fakeOrg({
          noFlows: true,
          duplicateRules: [],
          describes: {
            ...DESCRIBES,
            Account: object(
              'Account',
              '001',
              [{ name: 'Name' }, { name: 'Region__c', nillable: false }],
              [{ childSObject: 'Contact', field: 'AccountId', relationshipName: 'Contacts' }],
            ),
          },
        });
      let dir: string;

      /** A --config file holding `choices`. */
      function configFile(choices: unknown): string {
        dir = mkdtempSync(join(tmpdir(), 'forge-gap-decisions-'));
        const file = join(dir, 'config.json');
        writeFileSync(file, JSON.stringify(choices));
        return file;
      }

      afterEach(() => {
        vi.unstubAllEnvs();
        if (dir) rmSync(dir, { recursive: true, force: true });
      });

      it('says it answered by the default, and no longer BLOCKING', async () => {
        withOrgs(regionRequired());
        const file = configFile({
          defaultValues: [{ object: 'Account', field: 'Region__c', value: 'EMEA' }],
        });

        expect(await run(argv('--dry-run', '--skip-preflight', '--config', file))).toBeUndefined();

        expect(printed).toContain(
          `    answered by the run's decision: default "EMEA" — ${REQUIRED_WORDS}`,
        );
        expect(printed.filter((line) => line.includes('BLOCKING'))).toEqual([]);
      });

      it('still says BLOCKING a gap no decision of the run answers', async () => {
        withOrgs(regionRequired());
        const file = configFile({
          defaultValues: [{ object: 'Account', field: 'Name', value: 'Unnamed' }],
        });

        expect(await run(argv('--dry-run', '--skip-preflight', '--config', file))).toBeUndefined();

        expect(printed).toContain(`    BLOCKING: ${REQUIRED_WORDS}`);
      });

      it('gives the decision that answers it under targetGaps in --json', async () => {
        withOrgs(regionRequired());
        const file = configFile({
          defaultValues: [{ object: 'Account', field: 'Region__c', value: 'EMEA' }],
        });

        expect(
          await run(argv('--dry-run', '--skip-preflight', '--json', '--config', file)),
        ).toBeUndefined();

        const summary = JSON.parse(stdout) as {
          targetGaps: { gaps: Array<Record<string, unknown>> };
        };
        expect(
          summary.targetGaps.gaps
            .filter((gap) => gap.kind === 'required_field_missing')
            .map((gap) => [gap.field, gap.severity, gap.answeredBy]),
        ).toEqual([['Region__c', 'blocking', 'default "EMEA"']]);
      });

      /*
       * Given to `clone_record` as `defaultValues`, the value went twice to
       * the server's standard error, which an MCP client keeps in its logs.
       */
      it.each(['sandforge mcp', CLONE_ORG_PLAN_RELAY, CLONE_ORG_RELAY])(
        'says a default was given, never its value, relayed by "%s"',
        async (by) => {
          vi.stubEnv(RELAYED_BY_VARIABLE, by);
          withOrgs(regionRequired());
          const file = configFile({
            defaultValues: [{ object: 'Account', field: 'Region__c', value: 'EMEA' }],
          });

          expect(await run(argv('--skip-preflight', '--json', '--config', file))).toBeUndefined();

          expect(errored).toContain('  Account.Region__c  set_default, default given');
          expect(errored).toContain(
            `    answered by the run's decision: default given — ${REQUIRED_WORDS}`,
          );
          expect(`${errored.join('\n')}${stderr}`).not.toContain('EMEA');
          // The rows went in with it all the same.
          expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
        },
      );
    });
  });

  describe('before the first write', () => {
    const STORAGE = { DataStorageMB: { Max: 200, Remaining: 150 } };

    it('says the records it is about to write per object, and the data storage they take', async () => {
      withOrgs(fakeOrg({ noFlows: true, limits: STORAGE }));

      expect(await run(argv('--skip-preflight'))).toBeUndefined();

      const at = printed.indexOf(
        'write gate: 2 record(s) to write to TGT, about 0.01 MB of data storage',
      );
      expect(at).toBeGreaterThan(-1);
      expect(printed.slice(at + 1, at + 4)).toEqual([
        `  ${'Account'.padEnd(42)}${'1'.padStart(8)}`,
        `  ${'Contact'.padEnd(42)}${'1'.padStart(8)}`,
        '  data storage of TGT: 150 MB left of 200 MB',
      ]);
      expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
    });

    it('refuses a run past --max-total before it writes anything', async () => {
      withOrgs(fakeOrg({ noFlows: true, limits: STORAGE }));

      expect(await run(argv('--skip-preflight', '--max-total', '1'))).toBe(1);

      expect(stderr).toBe(
        'refused (MAX_TOTAL_EXCEEDED): The run would write 2 records, more than --max-total 1: ' +
          'narrow the clone (--max, --exclude-object, --filter), or raise --max-total. Nothing ' +
          'was written.\n',
      );
      expect(orgs.TGT.written).toEqual([]);
    });

    it('names --max-total and what narrows the clone as this script’s own to the reader of a command that takes none of them', async () => {
      // Relayed by the MCP server's clone_record, "raise --max-total" named a
      // parameter the tool does not take.
      vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge mcp');
      try {
        withOrgs(fakeOrg({ noFlows: true, limits: STORAGE }));

        expect(await run(argv('--skip-preflight', '--max-total', '1'))).toBe(1);

        expect(stderr).toBe(
          "refused (MAX_TOTAL_EXCEEDED): The run would write 2 records, more than the 1 this script's " +
            "own --max-total holds it to: narrow the clone with this script's own --max, " +
            '--exclude-object or --filter, or raise its --max-total. Nothing was written.\n',
        );
        expect(orgs.TGT.written).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('says to the reader of an environment what its file and its plan hold the run to, which no --max-total of its own raises', async () => {
      // Relayed by an apply, "raise its --max-total" sent the reader to a flag
      // the environment sets itself: the plan's count for the run, the
      // resource's maxTotal for its dry run.
      vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env apply');
      try {
        withOrgs(fakeOrg({ noFlows: true, limits: STORAGE }));

        expect(await run(argv('--skip-preflight', '--max-total', '1'))).toBe(1);
        expect(stderr).toBe(
          'refused (MAX_TOTAL_EXCEEDED): The run would write 2 records, more than the 1 its ' +
            'plan counted: the source holds more records than when it was planned. Plan again. ' +
            'Nothing was written.\n',
        );

        stdout = '';
        expect(await run(argv('--skip-preflight', '--max-total', '1', '--dry-run', '--json'))).toBe(
          1,
        );
        expect(JSON.parse(stdout)).toMatchObject({
          wouldBeRefused: [
            "The run would write 2 records, more than the 1 the resource's maxTotal holds it " +
              'to: narrow the resource in the file, or raise its maxTotal.',
          ],
          wouldBeRefusedCodes: ['MAX_TOTAL_EXCEEDED'],
        });
        expect(orgs.TGT.written).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('answers a refusal at its gate with --json on stdout, its code apart, as Sync does', async () => {
      // stdout stayed empty: a CI job's `jq .refused.code` read nothing.
      withOrgs(fakeOrg({ noFlows: true, limits: STORAGE }));

      expect(await run(argv('--skip-preflight', '--max-total', '1', '--json'))).toBe(1);

      expect(JSON.parse(stdout)).toEqual({
        tool: 'sandforge-clone',
        source: 'SRC',
        target: 'TGT',
        dryRun: false,
        refused: {
          code: 'MAX_TOTAL_EXCEEDED',
          message:
            'The run would write 2 records, more than --max-total 1: narrow the clone (--max, ' +
            '--exclude-object, --filter), or raise --max-total. Nothing was written.',
        },
        // What it had sent each org, beside what its gate priced, as the
        // summary of a run that went says them: a refusal said none.
        apiRequests: {
          // With the clock and the dates its write reads, the read of what the
          // target's automation did, as a run ends, and the row a duplicate rule of the target may refuse, sent again.
          target: {
            estimate: 8 + ORG_REACTION_MOST + 1,
            verdict: 'unread',
            unread: 'the limits the org answered list no DailyApiRequests',
            parts: { run: 8, observe: ORG_REACTION_MOST, duplicates: 1 },
            sent: 2,
          },
          source: { sent: 0 },
        },
        elapsedMs: expect.any(Number) as number,
      });
      expect(stderr.trimEnd().split('\n').at(-1)).toMatch(/^refused \(MAX_TOTAL_EXCEEDED\): /);
      expect(orgs.TGT.written).toEqual([]);
    });

    it('prices what it sent the target before its gate, so that its --json never says fewer requests than it sent', async () => {
      // Priced at its writes alone, a clone said about 2 requests of a run
      // whose reads of the target's automation had sent more before them;
      // a clone of the whole org and a seed priced what they had sent.
      for (const dryRun of [true, false]) {
        withOrgs(
          fakeOrg({
            limits: { ...STORAGE, DailyApiRequests: { Max: 15_000, Remaining: 14_000 } },
          }),
        );
        stdout = '';

        expect(
          await run(
            argv(
              '--skip-preflight',
              '--json',
              '--accept-automation',
              ...(dryRun ? ['--dry-run'] : []),
            ),
          ),
        ).toBeUndefined();

        const { apiRequests } = JSON.parse(stdout) as {
          apiRequests: { target: { estimate: number; sent: number } };
        };
        expect(apiRequests.target.sent).toBeGreaterThan(2);
        expect(apiRequests.target.estimate).toBeGreaterThanOrEqual(apiRequests.target.sent);
      }
    });

    it('announces in a dry run what its run is then priced at, the read of its user included', async () => {
      // Live, on every clone, the dry run said 128 requests and its run 129:
      // the run reads who it writes as before its gate, a dry run does not.
      const priced: Array<{ estimate: number; parts?: unknown }> = [];
      for (const dryRun of [true, false]) {
        withOrgs(
          fakeOrg({
            limits: { ...STORAGE, DailyApiRequests: { Max: 15_000, Remaining: 14_000 } },
          }),
        );
        // As jsforce asks who the session is: the org's root for the identity
        // URL, once, the user kept on the connection.
        const conn = orgs.TGT.conn as unknown as {
          request: (request: unknown) => Promise<unknown>;
          identity: () => Promise<unknown>;
          userInfo?: { id: string };
        };
        conn.identity = async () => {
          if (!conn.userInfo) await conn.request({ method: 'GET', url: '/services/data/v66.0' });
          conn.userInfo = { id: '005000000000001AAA' };
          return { user_id: conn.userInfo.id };
        };
        stdout = '';

        const line = ['--skip-preflight', '--json', '--accept-automation'];
        expect(await run(argv(...line, ...(dryRun ? ['--dry-run'] : [])))).toBeUndefined();

        const { target } = (
          JSON.parse(stdout) as {
            apiRequests: { target: { estimate: number; parts?: unknown; sent: number } };
          }
        ).apiRequests;
        priced.push({ estimate: target.estimate, parts: target.parts });
        if (!dryRun) expect(target.estimate).toBeGreaterThanOrEqual(target.sent);
      }
      expect(priced[0]).toEqual(priced[1]);
    });

    describe('when the target refuses records it has to be sent again', () => {
      const contacts = 40;
      const one = ROWS['Contact'];

      beforeEach(() => {
        ROWS['Contact'] = Array.from({ length: contacts }, (_, i) => ({
          Id: `003${String(i + 1).padStart(12, '0')}AAA`,
          LastName: `Key ${String(i + 1)}`,
          AccountId: ACCOUNT,
        }));
      });
      afterEach(() => {
        ROWS['Contact'] = one;
      });

      /**
       * A target that counts each read and write it is sent, and refuses the
       * contacts of a call for a duplicate, but one that comes alone.
       */
      function refusingTarget() {
        const target = fakeOrg({
          noFlows: true,
          duplicateRules: [],
          limits: { ...STORAGE, DailyApiRequests: { Max: 15_000, Remaining: 14_000 } },
        });
        const conn = target.conn as unknown as {
          request: (url: string) => Promise<unknown>;
          query: (soql: string) => Promise<unknown>;
          sobject: (name: string) => {
            describe: () => Promise<unknown>;
            create: (records: unknown, options?: unknown) => Promise<unknown[]>;
          };
        };
        const send = () => conn.request('/services/data/one');
        const { query, sobject } = conn;
        conn.query = async (soql) => {
          await send();
          return query(soql);
        };
        conn.sobject = (name) => {
          const { describe, create } = sobject(name);
          return {
            describe,
            create: async (records, options) => {
              await send();
              // On its own, a record is sent as one, and answered as one.
              const alone = !Array.isArray(records);
              const answers = await create(alone ? [records] : records, options);
              if (alone) return answers[0] as unknown[];
              if (name !== 'Contact') return answers;
              return answers.map(() => ({
                id: '',
                success: false,
                errors: [
                  { statusCode: 'DUPLICATES_DETECTED', message: 'Use one of these records?' },
                ],
              }));
            },
          };
        };
        return target;
      }

      it('says before it writes that more may go, and at its end how many went and why', async () => {
        withOrgs(refusingTarget());

        expect(await run(argv('--skip-preflight', '--keep-contact-points'))).toBeUndefined();

        const text = printed.join('\n');
        const [, estimate] =
          /API requests: about (\d+) \(more if TGT refuses records, which then go again\), of the /.exec(
            text,
          ) ?? [];
        const [, sent, more, said] =
          /^API requests: (\d+) sent to TGT, (\d+) more than the (\d+) said before the first write\. Calls sent again: 40 for the records a duplicate rule refused, each on its own\.$/m.exec(
            text,
          ) ?? [];
        expect(said).toBe(estimate);
        expect(Number(sent) - Number(estimate)).toBe(Number(more));
        expect(Number(more)).toBeGreaterThan(0);
      });

      it('names them in its --json summary, and says them on stderr', async () => {
        withOrgs(refusingTarget());

        expect(await run(argv('--skip-preflight', '--json'))).toBeUndefined();

        const { target } = (
          JSON.parse(stdout) as {
            apiRequests: {
              target: { estimate: number; sent: number; pastEstimate: number; sentAgain: unknown };
            };
          }
        ).apiRequests;
        expect(target.pastEstimate).toBe(target.sent - target.estimate);
        expect(target.sentAgain).toEqual([{ why: 'duplicateRule', calls: contacts }]);
        expect(errored.join('\n')).toContain(`${target.pastEstimate} more than the `);
      });
    });

    it('refuses records the target has no data storage left for, before it writes anything', async () => {
      withOrgs(fakeOrg({ noFlows: true, limits: { DataStorageMB: { Max: 200, Remaining: 0 } } }));

      expect(await run(argv('--skip-preflight'))).toBe(1);

      expect(stderr).toBe(
        'refused (STORAGE_EXCEEDED): The records to write take about 0.01 MB of data storage, ' +
          'and TGT has 0 MB left of ' +
          '200 MB: leave objects out, lower the records per object, or free data storage in ' +
          'TGT. Nothing was written.\n',
      );
      expect(orgs.TGT.written).toEqual([]);
    });

    it('says when it could not read what the target has left, and writes all the same', async () => {
      withOrgs(fakeOrg({ noFlows: true }));

      expect(await run(argv('--skip-preflight'))).toBeUndefined();

      expect(
        printed.some((line) =>
          line.startsWith('  the data storage TGT has left could not be read ('),
        ),
      ).toBe(true);
      expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
    });

    it('says on a dry run what would stop a real one there, and writes nothing', async () => {
      withOrgs(fakeOrg({ noFlows: true, limits: STORAGE }));

      expect(await run(argv('--skip-preflight', '--dry-run', '--max-total', '1'))).toBe(1);

      expect(printed).toContain(
        '  a real run would be refused (MAX_TOTAL_EXCEEDED): The run would write 2 records, ' +
          'more than --max-total 1: narrow the clone (--max, --exclude-object, --filter), or ' +
          'raise --max-total.',
      );
      expect(orgs.TGT.written).toEqual([]);
    });

    it("counts a Developer Edition's email alerts against its single emails, and writes nothing past them", async () => {
      // Live, on 2026-10-14: a clone of 36 contacts into a Developer Edition
      // said "36 workflow emails; 8019 of 8040 left" while its single emails
      // stood at −75 of 15, and its alerts took them to −117.
      const developerEdition = () =>
        fakeOrg({
          flowActions: [
            { name: 'Contact_Alert', label: 'Contact alert', actionType: 'emailAlert' },
          ],
          limits: {
            ...STORAGE,
            SingleEmail: { Max: 15, Remaining: 0 },
            DailyWorkflowEmails: { Max: 8_040, Remaining: 8_019 },
          },
        });
      withOrgs(developerEdition());

      expect(await run(argv('--skip-preflight', '--dry-run'))).toBe(1);

      expect(printed).toContain(
        '  emails: these records make TGT send about 1 single email (1 per Contact, by Contact ' +
          'welcome), its email alerts among them: TGT counts them against its single emails, ' +
          'as a Developer Edition does, more than the 0 of 15 it has left today: past them the ' +
          'action fails, and a record whose flow fails in the save is refused ' +
          '(CANNOT_EXECUTE_FLOW_TRIGGER). A bypass that keeps the flow quiet, or a smaller run, ' +
          'avoids it',
      );
      expect(printed).toContain(
        '  a real run would be refused (EMAILS_EXCEEDED): ' +
          "The target's automation would make TGT send about 1 " +
          'single email (its email alerts among them, as a Developer Edition counts them), 0 ' +
          'of 15 left today: past them, each record whose flow fails in the save is refused ' +
          "(CANNOT_EXECUTE_FLOW_TRIGGER), and the org's own emails stop for the rest of the " +
          "day. Assign the user a bypass that keeps what sends quiet — muting the target's " +
          'automation for the run (--mute-automation on the command line, the Mute box on a ' +
          "page) assigns, for the run alone, those the target's flows test — or write fewer " +
          'records.',
      );
      expect(orgs.TGT.written).toEqual([]);

      withOrgs(developerEdition());
      expect(await run(argv('--skip-preflight', '--accept-automation'))).toBe(1);

      expect(stderr).toContain("The target's automation would make TGT send about 1 single email ");
      // Under the code its dry run named.
      expect(stderr).toContain('refused (EMAILS_EXCEEDED): ');
      expect(stderr).toContain('Nothing was written.');
      expect(orgs.TGT.written).toEqual([]);
    });

    describe('emails that were not counted', () => {
      /**
       * A flow a package installed, run after a contact is created, as a
       * Developer Edition lists one: under its namespace, its active version
       * named after it, not by an id. No user reads its definition.
       */
      const PACKAGE_FLOW = {
        ApiName: 'survey_kit__Contact_Feedback',
        Label: 'Contact feedback',
        TriggerType: 'RecordAfterSave',
        RecordTriggerType: 'Create',
        TriggerObjectOrEvent: { QualifiedApiName: 'Contact' },
        ActiveVersionId: 'survey_kit__Contact_Feedback-1',
      };
      const LINE =
        '  emails: not counted, the definition of Contact feedback (hidden by the package ' +
        'survey_kit) on Contact could not be read';
      const packaged = () =>
        fakeOrg({ noFlows: true, moreFlows: [PACKAGE_FLOW], limits: STORAGE, duplicateRules: [] });

      it('says on a dry run that the emails of a flow a package installed were not counted, and gives it under writePlan', async () => {
        withOrgs(packaged());

        expect(await run(argv('--dry-run', '--skip-preflight', '--json'))).toBe(1);

        expect(errored).toContain(LINE);
        const summary = JSON.parse(stdout) as {
          writePlan: Record<string, unknown>;
          wouldBeRefused: string[];
        };
        expect(summary.writePlan).toEqual({
          totalRows: 2,
          storageBytes: 4096,
          objects: [
            { objectApiName: 'Account', rows: 1, storageBytes: 2048 },
            { objectApiName: 'Contact', rows: 1, storageBytes: 2048 },
          ],
          emailsUncounted:
            'the definition of Contact feedback (hidden by the package survey_kit) on Contact',
        });
        // A real run is refused for the flow that fires, not for its emails.
        expect(summary.wouldBeRefused).toEqual([
          expect.stringMatching(/^TGT runs automation on the records this clone inserts: /),
        ]);
      });

      it('says it of a flow whose version comes by its id, emptied by the package that hides it, and refuses the run until its emails are accepted', async () => {
        const hiding = () =>
          fakeOrg({
            noFlows: true,
            moreFlows: [hiddenFlowRow('Contact')],
            hidden: [HIDDEN_VERSION],
            limits: STORAGE,
            duplicateRules: [],
            deliverability: 'all',
          });
        withOrgs(hiding());
        expect(await run(argv('--dry-run', '--skip-preflight', '--json'))).toBe(1);

        const summary = JSON.parse(stdout) as {
          targetAutomation: { objects: Array<{ flows: unknown[] }> };
          writePlan: { emailsUncounted?: string };
          wouldBeRefused: string[];
        };
        expect(summary.targetAutomation.objects[0]?.flows).toEqual([
          expect.objectContaining({
            label: HIDDEN_FLOW_LABEL,
            condition: 'unreadable',
            hiddenByPackage: HIDING_PACKAGE,
          }),
        ]);
        expect(summary.writePlan.emailsUncounted).toBe(
          `the definition of ${HIDDEN_FLOW_LABEL} (hidden by the package ${HIDING_PACKAGE}) ` +
            'on Contact',
        );
        expect(summary.wouldBeRefused).toEqual([
          expect.stringMatching(/^TGT runs automation on the records this clone inserts: /),
          expect.stringContaining(HIDDEN_FLOW_LABEL),
        ]);

        withOrgs(hiding());
        expect(await run(argv('--skip-preflight', '--accept-automation'))).toBe(1);

        expect(stderr).toContain('refused (EMAILS_NOT_ACCEPTED): ');
        expect(orgs.TGT.written).toEqual([]);
      });

      it('says it on a real run and writes, the automation accepted', async () => {
        withOrgs(packaged());

        expect(await run(argv('--skip-preflight', '--accept-automation'))).toBeUndefined();

        expect(printed).toContain(LINE);
        expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
      });

      it('writes nothing and exits 1 without --accept-automation, for the flow that fires', async () => {
        withOrgs(packaged());

        expect(await run(argv('--skip-preflight'))).toBe(1);

        expect(stderr).toMatch(
          /^refused \(AUTOMATION_NOT_ACCEPTED\): TGT runs automation on the records this clone inserts: Contact: flow "Contact feedback"/,
        );
        expect(orgs.TGT.written).toEqual([]);
      });

      it('says nothing of it when every flow that fires was read', async () => {
        withOrgs(fakeOrg({ limits: STORAGE }));

        expect(await run(argv('--dry-run', '--skip-preflight', '--json'))).toBe(1);

        expect(errored.some((line) => line.startsWith('  emails: not counted'))).toBe(false);
        expect(JSON.parse(stdout)).toHaveProperty('writePlan');
        expect(JSON.parse(stdout).writePlan).not.toHaveProperty('emailsUncounted');
      });
    });
  });

  it('reads nothing of it when it only lists the objects of the graph', async () => {
    withOrgs();

    expect(await run(argv('--list-objects'))).toBeUndefined();

    expect(orgs.TGT.tooling).toEqual([]);
    expect(orgs.TGT.regular.some((soql) => soql.includes(' FROM FlowDefinitionView '))).toBe(false);
  });

  /** The permission set the target's bypass of the welcome flow is held by. */
  const DATA_LOAD = '0PSxx0000000001AAA';

  /**
   * The target, its permission sets and their assignments answered as
   * Salesforce answers them, and every write in the order it was sent: the
   * assignments and the records alike.
   */
  function mutableTarget(
    setup: MemoryPermissionOrgSetup = {},
    describes: Record<string, DescribeSObjectResult> = DESCRIBES,
    more: Parameters<typeof fakeOrg>[0] = {},
  ) {
    const events: string[] = [];
    const perms = memoryPermissionOrg({
      sets: [{ id: DATA_LOAD, name: 'Data_Load' }],
      beforeWrite: (write) => {
        events.push(`assignment ${write.kind}`);
      },
      ...setup,
    });
    const target = fakeOrg({
      permissionSets: [{ name: 'Data_Load', grants: 1 }],
      describes,
      ...more,
    });
    const base = target.conn as unknown as {
      query: (soql: string) => Promise<unknown>;
      sobject: (name: string) => Record<string, unknown> & {
        create: (records: unknown[], options?: unknown) => Promise<unknown>;
      };
    };
    const permsConn = perms.connection as unknown as {
      query: (soql: string) => Promise<unknown>;
      sobject: (name: string) => unknown;
      identity: () => Promise<unknown>;
    };
    const conn = Object.assign(Object.create(null) as object, target.conn, {
      identity: permsConn.identity,
      query: (soql: string) =>
        /FROM (UserPermissionAccess|PermissionSet|PermissionSetAssignment)\b/.test(soql)
          ? permsConn.query(soql)
          : base.query(soql),
      sobject: (name: string) => {
        if (name === 'PermissionSetAssignment') return permsConn.sobject(name);
        const object = base.sobject(name);
        return {
          ...object,
          create: async (records: unknown[], options?: unknown) => {
            events.push(`write ${name}`);
            return object.create(records, options);
          },
        };
      },
    });
    return { target: { ...target, conn: conn as unknown as Connection }, perms, events };
  }

  describe('--mute-automation', () => {
    it('assigns the set holding the bypass before the first write, asks only for what still runs, and takes it back after the last', async () => {
      const { target, perms, events } = mutableTarget();
      withOrgs(target);

      // Without --accept-automation: the welcome flow is muted, and nothing else fires.
      expect(await run(argv('--skip-preflight', '--mute-automation'))).toBeUndefined();

      expect(events).toEqual([
        'assignment insert',
        'write Account',
        'write Contact',
        'assignment delete',
      ]);
      expect(perms.assignments()).toEqual([]);
      expect(printed).toContain(
        'mute: assigned Data_Load to the user the run writes as in TGT, for the run alone',
      );
      expect(printed).toContain('  taken back: Data_Load, as the run ended');
    });

    /** The record type the target's accounts give one sent without a type. */
    const RETAIL = '012Fk00000RtAcCIAV';
    /**
     * The target's accounts, Master the user's default and one other type
     * open: an account sent without a type gets that one.
     */
    const TYPED_ACCOUNT = {
      ...DESCRIBES.Account,
      recordTypeInfos: [
        {
          active: true,
          available: true,
          defaultRecordTypeMapping: false,
          developerName: 'Retail',
          master: false,
          name: 'Retail',
          recordTypeId: RETAIL,
          urls: {},
        },
        {
          active: true,
          available: true,
          defaultRecordTypeMapping: true,
          developerName: 'Master',
          master: true,
          name: 'Master',
          recordTypeId: '012000000000000AAA',
          urls: {},
        },
      ],
    } as unknown as DescribeSObjectResult;

    it('reads the account’s record types again under the lease, gives the lease back after the last write, then reads back the type the target gave', async () => {
      const { target, perms, events } = mutableTarget({}, { ...DESCRIBES, Account: TYPED_ACCOUNT });
      const conn = target.conn as unknown as {
        query: (soql: string) => Promise<unknown>;
        sobject: (name: string) => Record<string, unknown> & { describe: () => Promise<unknown> };
      };
      const query = conn.query;
      const sobject = conn.sobject;
      const watched = Object.assign(Object.create(null) as object, conn, {
        query: async (soql: string) => {
          const readBack = /^SELECT RecordTypeId, COUNT\(Id\) n FROM (\w+) WHERE Id IN /.exec(soql);
          if (!readBack) return query(soql);
          events.push(`read back ${readBack[1]}`);
          return { totalSize: 1, done: true, records: [{ RecordTypeId: RETAIL, n: 1 }] };
        },
        sobject: (name: string) => {
          const object = sobject(name);
          return {
            ...object,
            describe: async () => {
              events.push(`describe ${name}`);
              return object.describe();
            },
          };
        },
      });
      withOrgs({ ...target, conn: watched as unknown as Connection });

      expect(await run(argv('--skip-preflight', '--mute-automation', '--json'))).toBeUndefined();

      // The describes before the lease are the run's reads; the one after it,
      // of the account alone, is read again for the set it assigned.
      const fromTheLease = events.slice(events.indexOf('assignment insert'));
      expect(fromTheLease).toEqual([
        'assignment insert',
        'describe Account',
        'write Account',
        'write Contact',
        'assignment delete',
        'read back Account',
      ]);
      const steps = events.map((event): WritePathStep => {
        if (event === 'assignment insert') return 'leaseAcquire';
        if (event === 'assignment delete') return 'leaseRelease';
        if (event.startsWith('write')) return 'write';
        if (event.startsWith('read back')) return 'recordTypeReadBack';
        return events.indexOf(event) > events.indexOf('assignment insert')
          ? 'afterLeaseCheck'
          : 'reads';
      });
      expect(writePathOrderDefects([...steps, 'result'])).toEqual([]);
      expect(perms.assignments()).toEqual([]);
      // Who the run writes as, three reads, the set assigned and taken back,
      // and the account's record types read again for it.
      expect(JSON.parse(stdout).apiRequests.target.parts).toMatchObject({ mute: 7 });
      expect(JSON.parse(stdout).result.recordTypesGiven).toEqual([
        {
          objectApiName: 'Account',
          rows: 1,
          why: { notRead: 1 },
          predicted: { developerName: 'Retail', label: 'Retail', basis: 'onlyOneOpen' },
          readBack: { read: 1, types: [{ developerName: 'Retail', label: 'Retail', rows: 1 }] },
        },
      ]);
    });

    it('prices on a dry run the record types its run reads again once the set is assigned', async () => {
      const { target } = mutableTarget({}, { ...DESCRIBES, Account: TYPED_ACCOUNT });
      withOrgs(target);

      expect(
        await run(argv('--skip-preflight', '--mute-automation', '--dry-run', '--json')),
      ).toBeUndefined();

      expect(JSON.parse(stdout).apiRequests.target.parts).toMatchObject({ mute: 7 });
    });

    it('says on a dry run the type the target would give the account, that the sets to assign may open others, and reads nothing back', async () => {
      const { target, perms } = mutableTarget({}, { ...DESCRIBES, Account: TYPED_ACCOUNT });
      withOrgs(target);

      expect(await run(argv('--skip-preflight', '--mute-automation', '--dry-run'))).toBeUndefined();

      expect(printed).toEqual(
        expect.arrayContaining([
          'record types the target would give the records created without one (1 object(s)):',
          '  Account  1 record(s) whose record type the run does not write: would go in as ' +
            'Retail, the only other Account record type open to the user the run writes as, ' +
            'whose describe names Master the default',
          '  the permission sets a real run assigns to mute the automation may open other record ' +
            'types to the user it writes as: it reads them again once assigned, and its summary ' +
            'says what the target gave',
        ]),
      );
      expect(perms.writes).toEqual([]);
      expect(orgs.TGT.regular.some((soql) => soql.includes('GROUP BY RecordTypeId'))).toBe(false);
    });

    // Two contacts, one reporting to the other: the second is written first or
    // the lookup waits for the second pass, which a rule of the target judges.
    it('refuses no lookup on a dry run for a rule tested on a permission its mute may lend, and names the rule', async () => {
      const describes = {
        ...DESCRIBES,
        Contact: object('Contact', '003', [
          { name: 'LastName' },
          { name: 'AccountId', type: 'reference', referenceTo: ['Account'], updateable: true },
          { name: 'ReportsToId', type: 'reference', referenceTo: ['Contact'], updateable: true },
        ]),
      };
      const rule = (id: string, name: string) => ({
        Id: id,
        ValidationName: name,
        NamespacePrefix: null,
        ErrorDisplayField: 'ReportsToId',
        ErrorMessage: 'Managers are set by HR.',
        EntityDefinition: { QualifiedApiName: 'Contact' },
      });
      const { target } = mutableTarget({}, describes, {
        // One of the form whose bypass is recognized, which has the
        // permissions of the user read; and one that tests its own otherwise.
        validationRules: [
          rule('03d000000000001AAA', 'Name_Required'),
          rule('03d000000000002AAA', 'Boss_Fixed'),
        ],
        ruleFormulas: {
          '03d000000000002AAA': 'IF($Permission.Load_Data, FALSE, ISCHANGED(ReportsToId))',
        },
      });
      const boss = '003000000000002AAA';
      const rows: Record<string, FakeRow[]> = {
        ...ROWS,
        Contact: [
          { Id: CONTACT, LastName: 'Key', AccountId: ACCOUNT, ReportsToId: boss },
          { Id: boss, LastName: 'Boss', AccountId: ACCOUNT, ReportsToId: CONTACT },
        ],
      };
      withOrgs(target, fakeOrg({ noFlows: true, describes, rows }));

      const line = ['--skip-preflight', '--dry-run', '--json', '--fail-on-partial'];
      expect(await run(argv(...line, '--mute-automation'))).toBeUndefined();

      const summary = JSON.parse(stdout) as {
        result: { status: string; errors: unknown[]; gaps: Array<{ detail?: object }> };
      };
      expect(summary.result).toMatchObject({ status: 'success', errors: [] });
      expect(
        summary.result.gaps.filter(({ detail }) => detail && 'secondPassLookups' in detail),
      ).toEqual([
        expect.objectContaining({
          value: 'Boss_Fixed',
          detail: expect.objectContaining({
            secondPassLookups: ['ReportsToId'],
            secondPassUnknown: 2,
          }) as object,
        }),
      ]);

      // Without the mute, the user holds no such permission: the rule refuses.
      stdout = '';
      expect(await run(argv(...line, '--accept-automation'))).toBe(3);
      expect((JSON.parse(stdout) as typeof summary).result.status).toBe('partial');
    });

    it('says on a dry run what would be muted and what still runs, and assigns nothing', async () => {
      const { target, perms } = mutableTarget();
      withOrgs(target);

      expect(await run(argv('--skip-preflight', '--mute-automation', '--dry-run'))).toBeUndefined();

      expect(printed).toContain(
        '  mute: planned, the permission set(s) holding Load_Data for the user it ' +
          'writes as in TGT, for the run alone; nothing is assigned yet',
      );
      expect(printed).toContain('    silenced: Contact: flow "Contact welcome" (bypass Load_Data)');
      expect(perms.writes).toEqual([]);
      // The flow it would mute is asked about no more.
      expect(printed).not.toContain(
        '  a real run would be refused (AUTOMATION_NOT_ACCEPTED): it writes nothing without ' +
          '--accept-automation: see what fires as it inserts and updates, or could not be read, ' +
          'above',
      );
    });

    it('says on a dry run every rule the set lifts beside the flow it silences, in its lines, its gap lines and its summary', async () => {
      // The trap org's shape: the set assigned for the welcome flow's bypass
      // holds a validation rule's too.
      const { target, perms } = mutableTarget();
      const withRule = fakeOrg({
        permissionSets: [{ name: 'Data_Load', grants: 2 }],
        alsoGranted: [{ id: '0CP000000000002AAA', name: 'Bypass_VR' }],
        validationRules: [
          {
            Id: '03d000000000001AAA',
            ValidationName: 'Name_Required',
            NamespacePrefix: null,
            ErrorDisplayField: 'LastName',
            ErrorMessage: 'A last name is required.',
            EntityDefinition: { QualifiedApiName: 'Contact' },
          },
        ],
        ruleFormula: 'AND(NOT($Permission.Bypass_VR), ISBLANK(LastName))',
      });
      withOrgs({
        ...target,
        conn: Object.assign(Object.create(null) as object, target.conn, {
          query: (soql: string) =>
            /FROM (UserPermissionAccess|PermissionSet|PermissionSetAssignment)\b/.test(soql)
              ? target.conn.query(soql)
              : withRule.conn.query(soql),
          tooling: withRule.conn.tooling,
          request: withRule.conn.request,
        }) as unknown as Connection,
      });

      // Without the mute, the rule's rows go again without the field, and the
      // target's admin is asked to turn it off.
      expect(await run(argv('--skip-preflight', '--dry-run', '--json'))).toBe(1);
      expect(errored).toContain(
        '    warning: validation rule "Name_Required" on LastName: "A last name is required." ' +
          '(not when $Permission.Bypass_VR; a row it refuses goes again without LastName)',
      );
      const deactivations = (json: string): unknown[] =>
        (
          (JSON.parse(json) as { adminChanges?: Array<{ changes: Array<{ change: string }> }> })
            .adminChanges ?? []
        ).flatMap((group) =>
          group.changes.filter((change) => change.change === 'deactivate_validation_rule'),
        );
      expect(deactivations(stdout)).toEqual([expect.objectContaining({ value: 'Name_Required' })]);
      errored.length = 0;
      stdout = '';

      expect(
        await run(argv('--skip-preflight', '--mute-automation', '--dry-run', '--json')),
      ).toBeUndefined();

      // With --json, the lines go to stderr.
      expect(errored).toContain(
        '    also lifts: validation rule "Name_Required" on Contact (Bypass_VR, in Data_Load)',
      );
      // Its gap line says the mute lifts it, its rows going in whole.
      expect(errored).toContain(
        '    the mute lifts it (Bypass_VR, in Data_Load): validation rule "Name_Required" on ' +
          'LastName: "A last name is required." (not when $Permission.Bypass_VR)',
      );
      const summary = JSON.parse(stdout) as {
        mutedAutomation?: { state: string; alsoLifted?: unknown[] };
        mutePlan?: { assign: Array<{ permissionSet: string }>; alsoLifts?: unknown[] };
      };
      expect(summary.mutedAutomation?.state).toBe('planned');
      expect(summary.mutedAutomation?.alsoLifted).toEqual([
        {
          objectApiName: 'Contact',
          kind: 'validationRule',
          name: 'Name_Required',
          permission: 'Bypass_VR',
          permissionSet: 'Data_Load',
        },
      ]);
      expect(summary.mutePlan?.assign.map((set) => set.permissionSet)).toEqual(['Data_Load']);
      expect(summary.mutePlan?.alsoLifts).toHaveLength(1);
      // The mute lifts the rule: its admin is no longer asked to turn it off.
      expect(deactivations(stdout)).toEqual([]);
      expect(perms.writes).toEqual([]);
    });

    it('says a rehearsal refusal by a rule the mute lifts lifted, the rehearsal taking no mute', async () => {
      // The trap org's shape: the set assigned for the welcome flow's bypass
      // holds the bypass of a rule that refuses a contact without an email.
      // The rehearsal assigns nothing, so the rule refused the contact, and
      // its line said a real run writes it again without the field, where the
      // run under the mute writes it whole.
      const withEmail = {
        ...DESCRIBES,
        Contact: object('Contact', '003', [
          { name: 'LastName' },
          { name: 'Email', type: 'email' },
          { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
        ]),
      };
      const { target, perms } = mutableTarget({}, withEmail);
      const withRule = fakeOrg({
        describes: withEmail,
        permissionSets: [{ name: 'Data_Load', grants: 2 }],
        alsoGranted: [{ id: '0CP000000000002AAA', name: 'Bypass_VR' }],
        validationRules: [
          {
            Id: '03d000000000001AAA',
            ValidationName: 'Email_Required',
            NamespacePrefix: null,
            ErrorDisplayField: 'Email',
            ErrorMessage: 'An email is required.',
            EntityDefinition: { QualifiedApiName: 'Contact' },
          },
        ],
        ruleFormula: 'AND(NOT($Permission.Bypass_VR), ISBLANK(Email))',
      });
      /** Each rehearsal call, answered as the platform answers it for a user without the bypass. */
      const halted = {
        body: [{ errorCode: 'PROCESSING_HALTED', message: 'halted' }],
        httpStatusCode: 400,
      };
      const composite = async (request: unknown): Promise<unknown> => {
        const { method, url, body } = request as { method?: string; url?: string; body?: string };
        if (method !== 'POST' || url !== '/composite')
          return withRule.conn.request(request as string);
        const sent = JSON.parse(body ?? '{}') as {
          compositeRequest: Array<{ body?: { records?: Array<Record<string, unknown>> } }>;
        };
        const collections = sent.compositeRequest.slice(0, -1);
        const answers: unknown[] = collections.map(() => halted);
        const at = collections.findIndex((sub) =>
          (sub.body?.records ?? []).some(
            (r) => (r['attributes'] as { type: string }).type === 'Contact' && !r['Email'],
          ),
        );
        if (at !== -1) {
          answers[at] = {
            body: (collections[at].body?.records ?? []).map(() => ({
              success: false,
              errors: [
                {
                  statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
                  message: 'An email is required.',
                  fields: ['Email'],
                },
              ],
            })),
            httpStatusCode: 200,
          };
        }
        answers.push(halted);
        return { compositeResponse: answers };
      };
      withOrgs({
        ...target,
        conn: Object.assign(Object.create(null) as object, target.conn, {
          query: (soql: string) =>
            /FROM (UserPermissionAccess|PermissionSet|PermissionSetAssignment)\b/.test(soql)
              ? target.conn.query(soql)
              : withRule.conn.query(soql),
          tooling: withRule.conn.tooling,
          request: composite,
        }) as unknown as Connection,
      });

      expect(
        await run(argv('--skip-preflight', '--rehearse', '--mute-automation')),
      ).toBeUndefined();

      // The rehearsal poses no mute: nothing is assigned.
      expect(perms.writes).toEqual([]);
      expect(printed).toContain(
        '  refused  Contact.Email: FIELD_CUSTOM_VALIDATION_EXCEPTION, 1 row(s), validation rule ' +
          '"Email_Required": the mute lifts it (Bypass_VR, in Data_Load), which the rehearsal ran ' +
          'without; a real run under it writes the row whole',
      );
      expect(printed.join('\n')).not.toContain('a real run writes it again without the field');

      // With --json, the refusal names the rule lifted, as its line says it:
      // a CI job reading detail.rule alone took the row for one the run loses.
      stdout = '';
      expect(
        await run(argv('--skip-preflight', '--rehearse', '--mute-automation', '--json')),
      ).toBeUndefined();
      const answered = JSON.parse(stdout) as {
        rehearsal: { gaps: Array<{ objectApiName: string; detail?: Record<string, unknown> }> };
      };
      expect(
        answered.rehearsal.gaps.map(({ objectApiName, detail }) => [objectApiName, detail]),
      ).toEqual([
        [
          'Contact',
          expect.objectContaining({
            statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
            rule: 'Email_Required',
            liftedByPermission: 'Bypass_VR',
            liftedByPermissionSet: 'Data_Load',
          }),
        ],
      ]);
      expect(perms.writes).toEqual([]);
    });

    it('offers no mute, in its lines nor in its refusal, to a user who cannot assign permission sets, and says why', async () => {
      // The right was read only as a lease was taken: the refusal of a clone
      // without the flag said "With --mute-automation, the clone assigns
      // Data_Load", and the clone run with it was refused, nothing written.
      const { target, perms } = mutableTarget({ canAssign: false, canManageUsers: false });
      withOrgs(target);

      expect(await run(argv('--skip-preflight'))).toBe(1);

      expect(stderr).not.toContain('With --mute-automation');
      expect(stderr).toContain(
        '--mute-automation would be refused: the user the run writes as cannot assign ' +
          'permission sets (neither Assign Permission Sets nor Manage Users).',
      );
      const lines = printed.join('\n');
      expect(lines).not.toContain('--mute-automation assigns them');
      expect(lines).toContain('--mute-automation would be refused');
      expect(perms.writes).toEqual([]);
    });

    it('writes nothing, and assigns nothing, for a user who cannot assign permission sets', async () => {
      const { target, perms, events } = mutableTarget({ canAssign: false });
      withOrgs(target);

      expect(await run(argv('--skip-preflight', '--mute-automation'))).toBe(1);

      expect(stderr).toContain('cannot assign permission sets');
      expect(events).toEqual([]);
      expect(perms.queries.some((soql) => /FROM PermissionSet\b/.test(soql))).toBe(false);
    });

    it('names the code of a refused mute in its line, and answers it with --json on stdout', async () => {
      withOrgs(mutableTarget({ canAssign: false }).target);

      expect(await run(argv('--skip-preflight', '--mute-automation', '--json'))).toBe(1);

      expect(stderr.trimEnd().split('\n').at(-1)).toMatch(
        /^refused \(MUTE_NO_RIGHT\): .*cannot assign permission sets/,
      );
      expect(JSON.parse(stdout)).toMatchObject({
        tool: 'sandforge-clone',
        dryRun: false,
        refused: { code: 'MUTE_NO_RIGHT' },
      });

      // A dry run names that code on its line and beside its words.
      withOrgs(mutableTarget({ canAssign: false }).target);
      stdout = '';
      expect(await run(argv('--skip-preflight', '--mute-automation', '--dry-run', '--json'))).toBe(
        1,
      );
      expect(errored).toContainEqual(
        expect.stringMatching(
          /^ {2}a real run would be refused \(MUTE_NO_RIGHT\): .*cannot assign permission sets/,
        ),
      );
      const dry = JSON.parse(stdout) as { wouldBeRefused: string[]; wouldBeRefusedCodes: string[] };
      expect(dry.wouldBeRefusedCodes[0]).toBe('MUTE_NO_RIGHT');
      expect(dry.wouldBeRefused[0]).toMatch(/cannot assign permission sets/);
    });

    // Run with the leases' folder turned read only once the lease was
    // journaled, the clone failed uncoded and left the set assigned.
    it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
      'refuses with its code and writes nothing when the journal of its lease cannot be written once the set is assigned, the set taken back',
      async () => {
        const leases = process.env['SANDFORGE_MUTE_LEASES_DIR']!;
        let readOnly = false;
        const { target, perms, events } = mutableTarget({
          beforeWrite: (write) => {
            events.push(`assignment ${write.kind}`);
            if (write.kind === 'insert' && !readOnly) {
              chmodSync(leases, 0o500);
              readOnly = true;
            }
          },
        });
        withOrgs(target);

        try {
          expect(await run(argv('--skip-preflight', '--mute-automation', '--json'))).toBe(1);
        } finally {
          if (readOnly) chmodSync(leases, 0o700);
        }

        expect(events).toEqual(['assignment insert', 'assignment delete']);
        expect(perms.assignments()).toEqual([]);
        expect(stderr.trimEnd().split('\n').at(-1)).toMatch(
          /^refused \(MUTE_FAILED\): The journal of the mute leases in .* could not be written \(EACCES\): .* What this run had assigned was taken back: Data_Load\.$/,
        );
        expect(JSON.parse(stdout)).toMatchObject({
          tool: 'sandforge-clone',
          dryRun: false,
          refused: { code: 'MUTE_FAILED' },
        });
      },
    );

    it('assigns nothing to a run refused at its write gate: the lease is taken once the gate lets the rows through', async () => {
      const { target, perms, events } = mutableTarget();
      withOrgs(target);

      // Two records read, one allowed: the gate refuses before the first write.
      expect(await run(argv('--skip-preflight', '--mute-automation', '--max-total', '1'))).toBe(1);

      expect(stderr).toContain('more than --max-total 1');
      expect(events).toEqual([]);
      expect(perms.assignments()).toEqual([]);
    });

    it('is read by the removal too', () => {
      expect(
        parseRemoveArgs([
          'node',
          'sandforge-clone.ts',
          '--remove',
          'summary.json',
          '--target',
          'TGT',
          '--mute-automation',
        ]).muteAutomation,
      ).toBe(true);
    });
  });

  describe('--checkpoint-first', () => {
    /** What the checkpoint of the clone would hold and cost, as its scope says. */
    const ESTIMATE: RunCheckpointEstimate = {
      state: 'planned',
      estimate: {
        records: 38,
        apiRequests: 68,
        apiRequestsLeft: 14_000,
        seconds: 44,
        bytes: 2_200_000,
      },
      objects: ['Account', 'Contact'],
      added: [],
      notHeld: [],
      keepDays: 7,
    };
    /** The checkpoint the take keeps. */
    const TAKEN: RunCheckpointTaken = {
      state: 'taken',
      checkpointId: 'ck-20261101-100000-a1b2',
      name: 'Before Forge run 2026-11-01 10:00 UTC',
      takenAt: '2026-11-01T10:00:05.000Z',
      expiresAt: '2026-11-08T10:00:00.000Z',
      objects: ['Account', 'Contact'],
      records: 2,
      bytes: 4_096,
      requests: 66,
      added: [],
      notHeld: [],
    };

    /**
     * The checkpoint the clone asks for, each call in `events` with the
     * target's writes: its scope answers `estimate`, its take `take`.
     */
    function checkpointsOf(
      events: string[],
      options: { estimate?: Partial<RunCheckpointEstimate>; take?: BeforeRunTake } = {},
    ) {
      const asked: CommandCheckpointAsk[] = [];
      const port: CommandCheckpoints = {
        scope: vi.fn(async (ask: CommandCheckpointAsk) => {
          asked.push(ask);
          events.push('scope');
          return { ...ESTIMATE, ...options.estimate };
        }),
        take: vi.fn(async () => {
          events.push('take');
          return options.take ?? { taken: true as const, checkpoint: TAKEN };
        }),
        settle: vi.fn(async (taken: RunCheckpointTaken, wrote: boolean) => {
          events.push(`settle ${String(wrote)}`);
          return wrote ? taken : { state: 'deleted' as const, deleted: 'nothingWritten' as const };
        }),
      };
      vi.mocked(commandCheckpoints).mockReturnValue(port);
      return { port, asked };
    }

    it('takes it once the gate let the rows through, before the lease and the first write, and keeps it once the run wrote', async () => {
      const { target, perms, events } = mutableTarget();
      withOrgs(target);
      const { asked } = checkpointsOf(events);

      expect(
        await run(argv('--skip-preflight', '--mute-automation', '--checkpoint-first', '--json')),
      ).toBeUndefined();

      expect(events).toEqual([
        'scope',
        'take',
        'assignment insert',
        'write Account',
        'write Contact',
        'assignment delete',
        'settle true',
      ]);
      // The flags stand for the question a command line is never asked.
      const steps = events.map((event): WritePathStep => {
        if (event === 'scope') return 'stillRunning';
        if (event === 'take') return 'checkpointTake';
        if (event === 'assignment insert') return 'leaseAcquire';
        if (event === 'assignment delete') return 'leaseRelease';
        if (event.startsWith('write')) return 'write';
        return 'result';
      });
      expect(writePathOrderDefects(['reads', 'leasePlan', 'question', ...steps])).toEqual([]);
      expect(perms.assignments()).toEqual([]);
      // The objects the rows go to, and nothing the muted flow would have started.
      // The read goes with them, which says what the rewind to it may fire.
      expect(asked).toMatchObject([
        {
          written: ['Account', 'Contact'],
          running: { firing: [], automation: { objectsRead: ['Account', 'Contact'], unread: [] } },
        },
      ]);
      expect(vi.mocked(commandCheckpoints).mock.calls[0][0]).toMatchObject({
        module: 'forge',
        request: {},
        session: { alias: 'TGT' },
        org: { id: '00D000000000002AAA', orgType: 'Sandbox' },
      });
      expect(JSON.parse(stdout).checkpoint).toEqual(TAKEN);
      // Said before the first write, with the command that rewinds to it, muting as the run did.
      expect(errored).toContain(
        "checkpoint before the run: ck-20261101-100000-a1b2 'Before Forge run 2026-11-01 10:00 " +
          "UTC', 2 object(s), 2 record(s), kept until 2026-11-08 UTC",
      );
      expect(errored).toContain(
        '  rewind to it: pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts rewind --org TGT --checkpoint ' +
          'ck-20261101-100000-a1b2 --mute-automation',
      );
    });

    it('keeps it when the only calls of the run lost their answer: the target may hold their records', async () => {
      // The run it keeps would have the next test's asked about a second copy.
      onTestFinished(() =>
        rmSync(join(process.env['SANDFORGE_JOURNAL_DIR']!, 'forge-runs'), {
          recursive: true,
          force: true,
        }),
      );
      const events: string[] = [];
      const target = fakeOrg({ noFlows: true });
      const base = target.conn as unknown as { sobject: (name: string) => object };
      const conn = Object.assign(Object.create(null) as object, target.conn, {
        sobject: (name: string) => ({
          ...base.sobject(name),
          create: async () => {
            throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
          },
        }),
      }) as unknown as typeof target.conn;
      withOrgs({ ...target, conn });
      checkpointsOf(events);

      await run(argv('--skip-preflight', '--checkpoint-first', '--json'));

      expect(events).toEqual(['scope', 'take', 'settle true']);
      const document = JSON.parse(stdout);
      expect(document.result.mayHaveBeenWritten).toHaveLength(2);
      expect(document.checkpoint).toEqual(TAKEN);
    });

    it('scopes it from what still runs as the rows go in: the flow that fires, unless the mute keeps it quiet', async () => {
      const unmuted: string[] = [];
      withOrgs(mutableTarget().target);
      const { asked } = checkpointsOf(unmuted);
      expect(
        await run(argv('--skip-preflight', '--accept-automation', '--checkpoint-first')),
      ).toBeUndefined();
      expect(asked[0].running.firing.map((entry) => [entry.name, entry.write])).toEqual([
        ['Contact welcome', 'insert'],
      ]);

      withOrgs(mutableTarget().target);
      const muted = checkpointsOf([]);
      expect(
        await run(argv('--skip-preflight', '--mute-automation', '--checkpoint-first')),
      ).toBeUndefined();
      expect(muted.asked[0].running.firing).toEqual([]);
    });

    it('says on a dry run what it would hold and cost, gives it under checkpoint, and takes nothing', async () => {
      const events: string[] = [];
      withOrgs(fakeOrg({ noFlows: true }));
      const { port } = checkpointsOf(events);

      expect(
        await run(argv('--skip-preflight', '--dry-run', '--checkpoint-first', '--json')),
      ).toBeUndefined();

      expect(events).toEqual(['scope']);
      expect(port.take).not.toHaveBeenCalled();
      expect(orgs.TGT.written).toEqual([]);
      expect(JSON.parse(stdout).checkpoint).toEqual(ESTIMATE);
      expect(errored).toContain(
        '  Checkpoint first: about 38 records of 2 objects, 68 API requests, 44 s, 2.1 MB on ' +
          "this machine, unencrypted, and none of the org's storage, kept 7 days.",
      );
    });

    it('refuses the run before the take, the lease and any write when its scope is refused, in the command’s words', async () => {
      const refusal = {
        code: 'RUN_WRITING' as const,
        message:
          'A SandForge run is writing to TGT: start this run once it has ended. No record was read.',
      };
      const { target, perms, events } = mutableTarget();
      withOrgs(target);
      checkpointsOf(events, { estimate: { refusal } });

      expect(await run(argv('--skip-preflight', '--mute-automation', '--checkpoint-first'))).toBe(
        1,
      );

      expect(events).toEqual(['scope']);
      expect(perms.assignments()).toEqual([]);
      expect(stderr).toBe(
        'refused (CHECKPOINT_REFUSED): The checkpoint before the run was refused: A SandForge ' +
          'run is writing to TGT: start ' +
          'this run once it has ended. Fix what refuses it, or run without --checkpoint-first to ' +
          'write without one. Nothing was written.\n',
      );

      // A dry run says it, and gives it under wouldBeRefused.
      withOrgs(mutableTarget().target);
      checkpointsOf([], { estimate: { refusal } });
      stdout = '';
      expect(await run(argv('--skip-preflight', '--dry-run', '--checkpoint-first', '--json'))).toBe(
        1,
      );
      expect(JSON.parse(stdout).wouldBeRefused).toContain(
        'The checkpoint before the run was refused: A SandForge run is writing to TGT: start ' +
          'this run once it has ended. Fix what refuses it, or run without --checkpoint-first to ' +
          'write without one.',
      );
      // Under the code the real run above was refused with.
      expect(JSON.parse(stdout).wouldBeRefusedCodes).toContain('CHECKPOINT_REFUSED');
    });

    it('writes nothing and assigns nothing when the take is refused', async () => {
      const { target, perms, events } = mutableTarget();
      withOrgs(target);
      checkpointsOf(events, {
        take: {
          taken: false,
          refusal: { code: 'DISK', message: 'Too little room. No record was read.' },
        },
      });

      expect(await run(argv('--skip-preflight', '--mute-automation', '--checkpoint-first'))).toBe(
        1,
      );

      expect(events).toEqual(['scope', 'take']);
      expect(perms.assignments()).toEqual([]);
      expect(stderr).toBe(
        'refused (CHECKPOINT_REFUSED): The checkpoint before the run was refused: Too little ' +
          'room. Fix what refuses it, leave ' +
          'an object out of it (--checkpoint-exclude-object <ApiName>), or run without ' +
          '--checkpoint-first to write without one. Nothing was written.\n',
      );
    });

    describe('of an object of the graph the rows hold none of', () => {
      /**
       * The account's cases join the graph, the source holding a case of
       * another account alone: the clone reads none. Their flow is the one
       * the mute keeps quiet; the contact's welcome no bypass does.
       */
      const withCases: Record<string, DescribeSObjectResult> = {
        ...DESCRIBES,
        Account: object(
          'Account',
          '001',
          [{ name: 'Name' }],
          [
            { childSObject: 'Contact', field: 'AccountId', relationshipName: 'Contacts' },
            { childSObject: 'Case', field: 'AccountId', relationshipName: 'Cases' },
          ],
        ),
        Case: object('Case', '500', [
          { name: 'Subject' },
          { name: 'AccountId', type: 'reference', referenceTo: ['Account'] },
        ]),
      };
      const CASE_FLOW = {
        ApiName: 'Case_Route',
        Label: 'Case route',
        TriggerType: 'RecordAfterSave',
        RecordTriggerType: 'Create',
        TriggerObjectOrEvent: { QualifiedApiName: 'Case' },
        ActiveVersionId: '301000000000003AAA',
      };
      /** The target, and a source that describes the cases too. */
      const casesTarget = () => {
        const made = mutableTarget({}, withCases, {
          moreFlows: [CASE_FLOW],
          unbypassed: [WELCOME_VERSION],
        });
        withOrgs(made.target);
        orgs = { SRC: fakeOrg({ describes: withCases }), TGT: made.target };
        return made;
      };

      beforeEach(() => {
        ROWS.Case = [
          { Id: '500000000000009AAA', Subject: 'Other', AccountId: '001000000000009AAA' },
        ];
      });
      afterEach(() => {
        delete ROWS.Case;
      });

      it('mutes and checkpoints only what the rows write: no set for a flow of cases it writes none of, and none of that flow in the checkpoint', async () => {
        // Run for real into a client's sandbox, three records to write: the
        // mute assigned the set of every validation rule for a flow of an
        // object with no row, and the checkpoint took eleven objects for the
        // automation of objects with no row.
        const { perms, events } = casesTarget();
        const { asked } = checkpointsOf(events);

        expect(
          await run(
            argv(
              '--skip-preflight',
              '--mute-automation',
              '--accept-automation',
              '--checkpoint-first',
            ),
          ),
        ).toBeUndefined();

        expect(events).toEqual(['scope', 'take', 'write Account', 'write Contact', 'settle true']);
        expect(perms.assignments()).toEqual([]);
        expect(asked.map((ask) => ask.written)).toEqual([['Account', 'Contact']]);
        expect(asked[0].running.firing.map((entry) => [entry.objectApiName, entry.name])).toEqual([
          ['Contact', 'Contact welcome'],
        ]);
        expect(printed).toContain(
          '  mute: planned again for the objects the rows write: Data_Load is not assigned, what ' +
            'it silences being on objects they write nothing of; nothing is left to mute, and the ' +
            'run goes on as without the option',
        );
      });

      it('says so on a dry run, and gives the plan made again under mutePlan', async () => {
        const { perms, events } = casesTarget();
        const { asked } = checkpointsOf(events);

        expect(
          await run(
            argv(
              '--skip-preflight',
              '--dry-run',
              '--mute-automation',
              '--accept-automation',
              '--checkpoint-first',
              '--json',
            ),
          ),
        ).toBeUndefined();

        const summary = JSON.parse(stdout) as {
          mutePlan: { assign: unknown[]; silenced: Array<{ objectApiName: string }> };
          mutedAutomation: { state: string };
          mutePlannedAgain?: { notAssigned: string[]; noLongerLifts: unknown[] };
        };
        expect(summary.mutePlan.assign).toEqual([]);
        expect(summary.mutePlan.silenced).toEqual([]);
        expect(summary.mutedAutomation.state).toBe('nothing');
        // What the plan made again no longer does, each by name.
        expect(summary.mutePlannedAgain).toEqual({ notAssigned: ['Data_Load'], noLongerLifts: [] });
        expect(asked[0].running.firing.map((entry) => entry.name)).toEqual(['Contact welcome']);
        expect(perms.assignments()).toEqual([]);
        expect(events).toEqual(['scope']);
      });
    });

    it('deletes the checkpoint of a run whose lease was refused after the take, before any write', async () => {
      const { target, events } = mutableTarget({
        refuseAssigning: { [DATA_LOAD]: 'INSUFFICIENT_ACCESS_OR_READONLY' },
      });
      withOrgs(target);
      checkpointsOf(events);
      // The process ends there: the checkpoint is deleted before it does.
      vi.mocked(process.exit).mockImplementation((code?: string | number | null) => {
        events.push('exit');
        throw new ExitCalled(typeof code === 'number' ? code : undefined);
      });

      expect(await run(argv('--skip-preflight', '--mute-automation', '--checkpoint-first'))).toBe(
        1,
      );

      expect(events.filter((event) => !event.startsWith('assignment'))).toEqual([
        'scope',
        'take',
        'settle false',
        'exit',
      ]);
      expect(events.some((event) => event.startsWith('write'))).toBe(false);
      expect(printed).toContain(BEFORE_RUN_DELETED_WORDS);
    });

    it('answers a lease refused after the take with --json on stdout, its code apart', async () => {
      const { target, events } = mutableTarget({
        refuseAssigning: { [DATA_LOAD]: 'INSUFFICIENT_ACCESS_OR_READONLY' },
      });
      withOrgs(target);
      checkpointsOf(events);

      expect(
        await run(argv('--skip-preflight', '--mute-automation', '--checkpoint-first', '--json')),
      ).toBe(1);

      expect(JSON.parse(stdout)).toMatchObject({ dryRun: false, refused: { code: 'MUTE_FAILED' } });
      expect(stderr.trimEnd().split('\n').at(-1)).toMatch(/^refused \(MUTE_FAILED\): /);
      expect(events.some((event) => event.startsWith('write'))).toBe(false);
    });

    it('stops at Ctrl-C during the take with nothing kept and nothing written, and exits 130', async () => {
      const { target, perms, events } = mutableTarget();
      withOrgs(target);
      checkpointsOf(events, { take: { taken: false, stopped: true } });

      expect(await run(argv('--skip-preflight', '--mute-automation', '--checkpoint-first'))).toBe(
        130,
      );

      expect(events).toEqual(['scope', 'take']);
      expect(perms.assignments()).toEqual([]);
      expect(printed).toContain(CHECKPOINT_STOPPED_WORDS);
    });

    it("refuses a run whose checkpoint takes it past the target's daily API requests, naming the checkpoint's part", async () => {
      const limits = {
        DataStorageMB: { Max: 200, Remaining: 150 },
        DailyApiRequests: { Max: 15_000, Remaining: 50 },
      };
      const events: string[] = [];
      withOrgs(fakeOrg({ noFlows: true, limits }));
      const { port } = checkpointsOf(events);

      expect(await run(argv('--skip-preflight', '--checkpoint-first'))).toBe(1);

      // Its two writes, the clock and the dates they read, the checkpoint's 68,
      // the 2 requests the command had sent the target before its gate, priced
      // as sent, and the 30 of the read after the run. The rows the target refuses for a record lock go
      // again, which no estimate counts: said, as a sync's refusal says it.
      expect(stderr).toBe(
        'refused (API_BUDGET_EXCEEDED): The run takes about 106 API requests (68 of them for the ' +
          "checkpoint taken first, 30 to read what the target's automation did after the run), and " +
          'TGT has 50 of its 15000 daily requests left: it would stop part way through, its ' +
          'records refused with REQUEST_LIMIT_EXCEEDED. Run it once the org has requests to ' +
          'spare — the limit is counted over the last 24 hours — or write fewer records. ' +
          `${LOCK_RESENDS_NOT_COUNTED} Nothing was written.\n`,
      );
      expect(port.take).not.toHaveBeenCalled();
      expect(orgs.TGT.written).toEqual([]);

      // Without the checkpoint, the run's own requests fit.
      withOrgs(fakeOrg({ noFlows: true, limits }));
      expect(await run(argv('--skip-preflight'))).toBeUndefined();
      expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
    });

    it("refuses a run past the target's daily API requests whatever it asks, saying them before it writes", async () => {
      withOrgs(
        fakeOrg({
          noFlows: true,
          limits: {
            DataStorageMB: { Max: 200, Remaining: 150 },
            DailyApiRequests: { Max: 15_000, Remaining: 1 },
          },
        }),
      );

      expect(await run(argv('--skip-preflight'))).toBe(1);

      // Its two writes, the clock and the dates they read, and the 2 requests
      // the command had sent the target before its gate: priced at its writes alone, a clone said fewer
      // requests than its summary's `sent`. Past what it has left without the
      // read after the run too, that read is named among them.
      expect(printed).toContain(
        '  API requests: about 38 (more if TGT refuses records, which then go again), of the 1 TGT ' +
          'has left of its 15000 a day: more than it has left',
      );
      expect(stderr).toBe(
        'refused (API_BUDGET_EXCEEDED): The run takes about 38 API requests (30 of them to read ' +
          "what the target's automation did after the run), and TGT has 1 of " +
          'its 15000 daily requests left: it ' +
          'would stop part way through, its records refused with REQUEST_LIMIT_EXCEEDED. Run it ' +
          'once the org has requests to spare — the limit is counted over the last 24 hours — or ' +
          `write fewer records. ${LOCK_RESENDS_NOT_COUNTED} Nothing was written.\n`,
      );
      expect(orgs.TGT.written).toEqual([]);
    });

    it('refuses the option where nothing would be kept to take back, or a run that wrote already is taken up', () => {
      for (const flag of [['--rehearse'], ['--list-objects'], ['--resume', 'run-1']]) {
        stderr = '';
        expect(() => parseArgs(argv('--checkpoint-first', ...flag))).toThrow(ExitCalled);
        expect(stderr).toMatch(new RegExp(`^--checkpoint-first does not go with ${flag[0]}: `));
      }
      expect(() =>
        parseRemoveArgs([
          'node',
          'sandforge-clone.ts',
          '--remove',
          'summary.json',
          '--target',
          'TGT',
          '--checkpoint-first',
        ]),
      ).toThrow(ExitCalled);
    });
  });

  describe('--accept-emails', () => {
    /** The welcome flow's alert, which emails each contact created. */
    const ALERT = [{ name: 'Welcome_Alert', label: 'Welcome alert', actionType: 'emailAlert' }];
    const LIMITS = {
      DataStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
      SingleEmail: { Max: 15, Remaining: 15 },
      DailyWorkflowEmails: { Max: 500, Remaining: 500 },
    };
    /** A target whose welcome flow emails each contact, and whose Apex answers as `deliverability`. */
    const sending = (deliverability: 'all' | 'closed' | (string & {}) = 'all') =>
      fakeOrg({ flowActions: ALERT, limits: LIMITS, deliverability });

    it('refuses a run on All email with --accept-automation alone, exit 1, nothing written, and the read sends nothing else', async () => {
      withOrgs(sending());

      expect(await run(argv('--skip-preflight', '--accept-automation'))).toBe(1);

      expect(orgs.TGT.written).toEqual([]);
      expect(orgs.TGT.anonymous).toEqual([
        '/tooling/executeAnonymous?anonymousBody=' +
          encodeURIComponent('Messaging.reserveSingleEmailCapacity(1);'),
      ]);
      expect(stderr).toBe(
        'refused (EMAILS_NOT_ACCEPTED): TGT delivers every email its automation sends (Setup > ' +
          'Deliverability: All email), and ' +
          'what still runs as this clone writes its records sends some: flow "Contact welcome" on ' +
          'Contact. They go to the addresses the records and the alerts name: those this clone ' +
          "writes are under .invalid, but not the records' owners, the records already in TGT, " +
          'nor an address an alert names. Nothing was written. Add --accept-emails to clone all ' +
          "the same, set the org's deliverability to System email only, or turn off what sends " +
          'them.\n',
      );
      // Said with the rest of what fires, before a row is read; refused once
      // they are, the contacts of the account among them.
      const line = printed.indexOf(
        '  deliverability: All email — the emails of what still runs go out (read with one line ' +
          'of anonymous Apex that sends nothing)',
      );
      expect(line).toBeGreaterThan(-1);
      expect(line).toBeLessThan(printed.indexOf('record-type mapping…'));
    });

    it('answers --json with the code of what refused it, each of both at once', async () => {
      withOrgs(sending());

      expect(await run(argv('--skip-preflight', '--accept-automation', '--json'))).toBe(1);

      expect(JSON.parse(stdout)).toMatchObject({
        tool: 'sandforge-clone',
        target: 'TGT',
        dryRun: false,
        refused: { code: 'EMAILS_NOT_ACCEPTED' },
      });
      expect(JSON.parse(stdout)).not.toHaveProperty('alsoRefused');

      withOrgs(sending());
      stdout = '';
      expect(await run(argv('--skip-preflight', '--json'))).toBe(1);

      expect(JSON.parse(stdout)).toMatchObject({
        refused: { code: 'AUTOMATION_NOT_ACCEPTED' },
        alsoRefused: [{ code: 'EMAILS_NOT_ACCEPTED' }],
      });
    });

    it('prints a summary --remove reads as a run that wrote nothing, not one to clean up after', async () => {
      withOrgs(sending());

      expect(await run(argv('--skip-preflight', '--accept-automation', '--json'))).toBe(1);

      expect(parseRunSummary(stdout)).toEqual({
        refusal:
          'is the summary of a run refused before its first write (EMAILS_NOT_ACCEPTED), which ' +
          'wrote nothing to the target: there is nothing of it to delete.',
      });
    });

    it('writes once given --accept-emails', async () => {
      withOrgs(sending());

      expect(
        await run(argv('--skip-preflight', '--accept-automation', '--accept-emails')),
      ).toBeUndefined();

      expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
    });

    it('never takes --accept-emails for --accept-automation: both refusals said at once', async () => {
      withOrgs(sending());

      expect(await run(argv('--skip-preflight', '--accept-emails'))).toBe(1);

      expect(orgs.TGT.written).toEqual([]);
      expect(stderr).toContain('Add --accept-automation to clone all the same');
      expect(stderr).not.toContain('Add --accept-emails');

      withOrgs(sending());
      stderr = '';
      expect(await run(argv('--skip-preflight'))).toBe(1);
      expect(stderr).toContain('Add --accept-emails to clone all the same');
      expect(stderr.split('\n').filter((line) => line !== '')).toHaveLength(2);
    });

    it('asks nothing of an org on System email only or No access, and says why in a line', async () => {
      withOrgs(sending('closed'));

      expect(await run(argv('--skip-preflight', '--accept-automation'))).toBeUndefined();

      expect(orgs.TGT.written).toEqual(['Account', 'Contact']);
      expect(printed).toContain(
        '  deliverability: System email only or No access — none of the emails its flows, ' +
          'processes, workflow rules and Apex send goes out, and the org still counts them against ' +
          'its daily email limits (read with one line of anonymous Apex ' +
          'that sends nothing)',
      );
    });

    it('refuses on any other answer of the org, its words in the refusal', async () => {
      withOrgs(sending('System.LimitException: Too many'));

      expect(await run(argv('--skip-preflight', '--accept-automation'))).toBe(1);

      expect(stderr).toContain(
        'Whether TGT delivers the emails its automation sends could not be read (the org ' +
          'answered: System.LimitException: Too many)',
      );
      expect(stderr).toContain('check Setup > Deliverability');
      expect(orgs.TGT.written).toEqual([]);
    });

    it('says where they go by --keep-contact-points', async () => {
      withOrgs(sending());

      expect(
        await run(argv('--skip-preflight', '--accept-automation', '--keep-contact-points')),
      ).toBe(1);

      expect(stderr).toContain('those of the records this clone writes, as they hold them');
      expect(stderr).not.toContain('.invalid');
    });

    it('names --mute-automation for what a bypass a permission set holds keeps quiet', async () => {
      withOrgs(
        fakeOrg({
          flowActions: ALERT,
          limits: LIMITS,
          permissionSets: [{ name: 'Data_Load', grants: 1 }],
          deliverability: 'all',
        }),
      );

      expect(await run(argv('--skip-preflight', '--accept-automation'))).toBe(1);

      expect(stderr).toContain(
        '--mute-automation keeps quiet flow "Contact welcome" on Contact, which tests a bypass a ' +
          'permission set of TGT holds.',
      );
    });

    it('says on a dry run what a real run would be refused for, and gives the reading with --json', async () => {
      withOrgs(sending());

      expect(
        await run(argv('--skip-preflight', '--dry-run', '--accept-automation', '--json')),
      ).toBe(1);

      const summary = JSON.parse(stdout) as {
        wouldBeRefused: string[];
        wouldBeRefusedCodes: string[];
        targetAutomation: { deliverability?: unknown };
      };
      expect(summary.wouldBeRefused).toContainEqual(
        expect.stringContaining('Add --accept-emails to clone all the same'),
      );
      // Each beside the code a real run is refused with, in the same order.
      expect(
        summary.wouldBeRefusedCodes[
          summary.wouldBeRefused.findIndex((words) => words.includes('Add --accept-emails'))
        ],
      ).toBe('EMAILS_NOT_ACCEPTED');
      expect(summary.wouldBeRefusedCodes).toHaveLength(summary.wouldBeRefused.length);
      expect(summary.targetAutomation.deliverability).toEqual({ level: 'all' });
      expect(errored).toContainEqual(
        expect.stringContaining(
          '  a real run would be refused (EMAILS_NOT_ACCEPTED): TGT delivers every email',
        ),
      );
    });

    it('runs no Apex in a production org a dry run reads, and says it was not read', async () => {
      const prod = sending();
      const answer = prod.conn.query.bind(prod.conn);
      (prod.conn as unknown as { query: (soql: string) => Promise<unknown> }).query = async (
        soql: string,
      ) =>
        soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1'
          ? { totalSize: 1, done: true, records: [{ Id: '00D000000000002AAA', IsSandbox: false }] }
          : soql === 'SELECT OrganizationType FROM Organization LIMIT 1'
            ? { totalSize: 1, done: true, records: [{ OrganizationType: 'Enterprise Edition' }] }
            : answer(soql);
      withOrgs(prod);

      expect(
        await run(argv('--skip-preflight', '--dry-run', '--accept-automation', '--json')),
      ).toBe(1);

      expect(orgs.TGT.anonymous).toEqual([]);
      expect(JSON.parse(stdout).targetAutomation.deliverability).toEqual({
        unread: 'SandForge runs no Apex in a production org',
      });
    });

    it('reads nothing of the org when nothing that fires sends an email', async () => {
      withOrgs(fakeOrg({ limits: LIMITS }));

      expect(await run(argv('--skip-preflight', '--accept-automation'))).toBeUndefined();

      expect(orgs.TGT.anonymous).toEqual([]);
      expect(printed.some((line) => line.includes('deliverability:'))).toBe(false);
    });

    it('counts what the read sent among the run’s requests, named in the line of the requests', async () => {
      withOrgs(
        fakeOrg({
          flowActions: ALERT,
          limits: { ...LIMITS, DailyApiRequests: { Max: 15_000, Remaining: 3 } },
          deliverability: 'closed',
        }),
      );

      expect(await run(argv('--skip-preflight', '--accept-automation'))).toBe(1);

      expect(stderr).toContain('3 of them to read whether the target delivers its emails');
      expect(orgs.TGT.written).toEqual([]);
    });

    it('reads nothing, and asks nothing of the emails, when the mute keeps every sender quiet', async () => {
      const { target, events } = mutableTarget({}, DESCRIBES, {
        flowActions: ALERT,
        limits: LIMITS,
      });
      withOrgs(target);

      expect(await run(argv('--skip-preflight', '--mute-automation'))).toBeUndefined();

      expect(orgs.TGT.anonymous).toEqual([]);
      expect(events).toEqual([
        'assignment insert',
        'write Account',
        'write Contact',
        'assignment delete',
      ]);
    });

    it('keeps the order of the write path: the read before the lease, the lease before the writes', async () => {
      const { target, events } = mutableTarget({}, DESCRIBES, {
        flowActions: ALERT,
        limits: LIMITS,
        deliverability: 'all',
        // A flow that emails each contact too, and that no bypass keeps quiet.
        moreFlows: [
          {
            ...SYNC_FLOW,
            ApiName: 'Contact_Notice',
            Label: 'Contact notice',
            RecordTriggerType: 'Create',
          },
        ],
        unbypassed: [String(SYNC_FLOW.ActiveVersionId)],
      });
      const request = target.conn.request.bind(target.conn);
      (target.conn as unknown as { request: (r: unknown) => Promise<unknown> }).request = async (
        r: unknown,
      ) => {
        const url = (r as { url?: string }).url ?? '';
        if (url.startsWith('/tooling/executeAnonymous')) events.push('deliverability read');
        return request(r as never);
      };
      withOrgs(target);

      expect(
        await run(
          argv('--skip-preflight', '--mute-automation', '--accept-automation', '--accept-emails'),
        ),
      ).toBeUndefined();

      const steps = events.map((event): WritePathStep => {
        if (event === 'deliverability read') return 'deliverabilityRead';
        if (event === 'assignment insert') return 'leaseAcquire';
        if (event === 'assignment delete') return 'leaseRelease';
        return 'write';
      });
      expect(events).toEqual([
        'deliverability read',
        'assignment insert',
        'write Account',
        'write Contact',
        'assignment delete',
      ]);
      // The flags stand for the question a command line is never asked.
      expect(
        writePathOrderDefects([
          'reads',
          'leasePlan',
          'stillRunning',
          ...steps.slice(0, 1),
          'question',
          ...steps.slice(1),
          'result',
        ]),
      ).toEqual([]);
    });

    it('reads the flag apart from --accept-automation, and says it in --help', async () => {
      expect(parseArgs(argv('--accept-emails'))).toMatchObject({
        acceptEmails: true,
        acceptAutomation: false,
      });
      expect(parseArgs(argv('--accept-automation'))).toMatchObject({
        acceptEmails: false,
        acceptAutomation: true,
      });
      expect(await run(['node', 'sandforge-clone.ts', '--help'])).toBe(0);
      expect(stdout).toMatch(/--accept-emails\s+write although the target delivers every email/);
      expect(stdout).toContain('--accept-automation never stands for');
      expect(stdout).toContain('(EMAILS_NOT_ACCEPTED)');
    });
  });
});
