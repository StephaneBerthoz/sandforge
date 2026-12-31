import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import {
  forgetRefusedSessions,
  noteRefusedSession,
} from '../src/core/connection/refusedSession.js';
import { sessionRenewedWords } from './sfFailure.js';
import type { ForgeTargetAutomation, OrgCheckpoint } from '@sandforge/shared';

import { createPanelHost, orgFromIdentity } from './panelHost.js';
import type { PanelHost, PanelHostOptions, PanelHostWiring, PanelRequest } from './panelHost.js';
import { main, undoChangedSinceLines } from './sandforge-checkpoint.js';
import { commandRequests } from './commandRequests.js';
import { commandOf, typedWord } from './invocation.js';
import { CallsOut } from '../src/modules/sync/callsOut.js';
import { noteStorageBegun, runsNotedIn } from '../src/modules/forge/storageWritten.js';
import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { stagingRefusal } from '../src/modules/checkpoint/stagingQuestion.js';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { connectionCheck } from '../src/core/connection/connectionChecks.js';
import { tallyInForce } from '../src/core/connection/requestTally.js';
import {
  openCheckpointStore,
  rewindDirOf,
  type OrgCheckpointStore,
} from '../src/modules/checkpoint/OrgCheckpointStore.js';
import {
  MEMORY_ORG_USER,
  type MemoryChild,
  type MemoryOrgRequest,
  type MemoryRow,
} from '../src/test/memoryRemovalOrg.js';
import { MemoryRestoreOrg } from '../src/test/memoryRestoreOrg.js';
import { openMasking } from '../src/test/openMasking.js';
import { defaultBackupStoreOf } from './backupStore.js';
import { fileConfigStore } from './fileConfigStore.js';
import { markDataChange } from '../src/modules/checkpoint/dataChangeMarks.js';

vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The command line of Checkpoint & Rewind run whole, through the extension's
 * own host (`panelHost.ts`): the Checkpoints page's handler answers it, over a
 * store of the test's own, on the memory org the bricks run on. Only what
 * reaches past this machine is stood in for: the `sf` CLI's session and the
 * identity query of a connection (the host's `connect`), and the org itself.
 */

const ORG_ID = '00D000000000001AAA';
const REFRESHED_ORG_ID = '00D000000000009AAA';
const AUTOMATED_PROCESS = '005000000000002AAA';
const COLLEAGUE = '005000000000003AAA';

/** T0 on the org's clock. */
const T0 = Date.parse('2026-10-22T14:05:12.731Z');

// This machine's clock pinned a minute after T0, going on: what the store
// and the handler date by it — an undo's fifteen days, a checkpoint's expiry —
// reads as the tests' org does, whatever day they run. Left to the real one,
// every undo these tests offer was refused fifteen days after they were written.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: T0 + 60_000, shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
});

const LONG_AGO = Date.parse('2026-10-01T09:00:00.000Z');
let clock = T0;

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

const STAMP_FIELDS = [
  { name: 'Id', label: 'Id', type: 'id', permissionable: false },
  { name: 'SystemModstamp', label: 'System Modstamp', type: 'datetime', permissionable: false },
  { name: 'CreatedDate', label: 'Created Date', type: 'datetime', permissionable: false },
  {
    name: 'CreatedById',
    label: 'Created By',
    type: 'reference',
    referenceTo: ['User'],
    permissionable: false,
  },
  {
    name: 'LastModifiedDate',
    label: 'Last Modified Date',
    type: 'datetime',
    permissionable: false,
  },
  {
    name: 'LastModifiedById',
    label: 'Last Modified By',
    type: 'reference',
    referenceTo: ['User'],
    permissionable: false,
  },
  { name: 'IsDeleted', label: 'Deleted', type: 'boolean', permissionable: false },
];
// Labelled as the org describes every field: what a rewind's give-back reads them by.
const writable = (name: string) => ({
  name,
  label: name,
  type: 'string',
  createable: true,
  updateable: true,
  nillable: true,
});
const FIELDS: Record<string, unknown[]> = {
  Account: [...STAMP_FIELDS, writable('Name')],
  Case: [...STAMP_FIELDS, writable('Subject')],
};

/**
 * The memory org as the handler reaches it: a global describe, `/limits`, its
 * record and its user; its updates made, as a rewind's give-back sends them.
 */
class CliTestOrg extends MemoryRestoreOrg {
  limits = { Max: 15_000, Remaining: 14_900 };
  /** Whether each read of its clock moves it a second, as time passes during a rewind. */
  ticking = false;
  /** Told of each update, once it is made. */
  afterUpdate?: (objectApiName: string) => void;
  /** What a read of a Bulk API job by its id answers with. */
  jobRead = (jobId: string): Promise<unknown> =>
    Promise.reject(new Error(`No job ${jobId} was sent to this org`));

  constructor(
    says: { sandbox?: boolean; edition?: string; children?: Record<string, MemoryChild[]> } = {},
  ) {
    super(says.children ?? {}, { now: () => clock });
    clock = LONG_AGO;
    for (const [name, fields] of Object.entries(FIELDS)) this.changeSchema(name, fields);
    this.add('Organization', {
      Id: ORG_ID,
      IsSandbox: says.sandbox ?? false,
      OrganizationType: says.edition ?? 'Developer Edition',
    });
    this.add('UserPermissionAccess', {
      Id: '0Up000000000001AAA',
      PermissionsViewAllData: true,
      PermissionsModifyAllData: true,
      PermissionsViewEncryptedData: false,
      PermissionsEmailSingle: true,
    });
    this.add('User', { Id: AUTOMATED_PROCESS, UserType: 'AutomatedProcess' });
    this.add('Account', { Id: id('001', 1), Name: 'Northwind' });
    this.add('Account', { Id: id('001', 2), Name: 'Contoso' });
    this.add('Case', { Id: id('500', 1), Subject: 'Broken' });
    clock = T0;
  }

  override async describeGlobal(): Promise<unknown> {
    this.requests++;
    return {
      sobjects: Object.keys(FIELDS).map((name) => ({
        name,
        label: name,
        queryable: true,
        createable: true,
        updateable: true,
        deletable: true,
        layoutable: true,
      })),
    };
  }

  override async request(request: MemoryOrgRequest): Promise<unknown> {
    if (request.method === 'GET' && request.url.endsWith('/limits')) {
      this.requests++;
      return { DailyApiRequests: this.limits };
    }
    return super.request(request);
  }

  override async serverTime(): Promise<string> {
    if (this.ticking) clock += 1_000;
    return super.serverTime();
  }

  override async update(
    objectApiName: string,
    records: Array<Record<string, unknown>>,
  ): Promise<unknown> {
    const answer = await super.update(objectApiName, records);
    this.afterUpdate?.(objectApiName);
    return answer;
  }
}

/** The memory org with a third object, and more records of each: three Accounts, two Cases, two Contacts. */
class ThreeObjectOrg extends CliTestOrg {
  constructor() {
    super();
    clock = LONG_AGO;
    this.changeSchema('Contact', [...STAMP_FIELDS, writable('LastName')]);
    this.add('Account', { Id: id('001', 3), Name: 'Fabrikam' });
    this.add('Case', { Id: id('500', 2), Subject: 'Slow' });
    this.add('Contact', { Id: id('003', 1), LastName: 'Lee' });
    this.add('Contact', { Id: id('003', 2), LastName: 'Diaz' });
    clock = T0;
  }

  override async describeGlobal(): Promise<unknown> {
    const global = (await super.describeGlobal()) as { sobjects: Array<{ name: string }> };
    const [account] = global.sobjects;
    return { sobjects: [...global.sobjects, { ...account, name: 'Contact', label: 'Contact' }] };
  }
}

/**
 * An org with Contacts to Multiple Accounts: the platform writes a relation
 * with each contact, which goes with its contact or its account.
 */
class RelationsOrg extends CliTestOrg {
  constructor() {
    super({
      children: {
        Account: [
          { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
          { childSObject: 'AccountContactRelation', field: 'AccountId', cascadeDelete: true },
        ],
        Contact: [
          { childSObject: 'AccountContactRelation', field: 'ContactId', cascadeDelete: true },
        ],
      },
    });
    const parent = (name: string, to: string) => ({
      ...writable(name),
      type: 'reference',
      referenceTo: [to],
    });
    this.changeSchema('Contact', [
      ...STAMP_FIELDS,
      writable('LastName'),
      parent('AccountId', 'Account'),
    ]);
    this.changeSchema('AccountContactRelation', [
      ...STAMP_FIELDS,
      { ...parent('AccountId', 'Account'), updateable: false },
      { ...parent('ContactId', 'Contact'), updateable: false },
      writable('Roles'),
      { ...writable('IsDirect'), type: 'boolean', createable: false, updateable: false },
    ]);
  }

  override async describeGlobal(): Promise<unknown> {
    const global = (await super.describeGlobal()) as { sobjects: Array<{ name: string }> };
    const [account] = global.sobjects;
    return {
      sobjects: [
        ...global.sobjects,
        ...['Contact', 'AccountContactRelation'].map((name) => ({ ...account, name, label: name })),
      ],
    };
  }
}

/**
 * The org behind a connection shaped as jsforce's, as every read of the
 * handler and its snapshot takes it, and as a rewind and an undo write
 * through it: updates and deletes by object, undeletes by SOAP. Its Tooling
 * API answers nothing: what the org runs as a rewind writes cannot be read.
 */
function connectionOf(org: CliTestOrg, onQuery: (soql: string) => void) {
  return {
    get version() {
      return org.version;
    },
    request: (request: MemoryOrgRequest) => org.request(request),
    query: (soql: string, options?: { scanAll?: boolean }) => {
      onQuery(soql);
      return org.query(soql, options);
    },
    queryMore: (nextRecordsUrl: string) => org.queryMore(nextRecordsUrl),
    describe: (objectApiName: string) => org.describe(objectApiName),
    describeGlobal: () => org.describeGlobal(),
    tooling: { describeGlobal: () => Promise.resolve({ sobjects: [] }) },
    bulk2: {
      job: (_type: string, { id: jobId }: { id: string }) => ({ check: () => org.jobRead(jobId) }),
    },
    sobject: (objectApiName: string) => ({
      create: (records: Array<Record<string, unknown>>) => org.create(objectApiName, records),
      update: (records: Array<Record<string, unknown>>) => org.update(objectApiName, records),
      destroy: (ids: string[]) => org.destroy(objectApiName, ids),
    }),
    soap: {
      getServerTimestamp: async () => ({ timestamp: await org.serverTime() }),
      getUserInfo: async () => ({ userId: await org.userId() }),
      undelete: (ids: string[]) => org.undelete(ids),
    },
  };
}

interface Harness {
  org: CliTestOrg;
  /** The store the command keeps its checkpoints in, opened as the test reads it. */
  store: OrgCheckpointStore;
  storeDir: string;
  /** The aliases the command connected, in order: what reached past this machine. */
  connected: string[];
  /** The Organization Id the next connection answers with. */
  answersAs: (organizationId: string) => void;
  /** Called with every statement the org is sent. */
  onQuery: (hook: (soql: string) => void) => void;
  run: (...args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  /** The command run over another store: a teammate's machine. */
  runIn: (
    storeDir: string,
    ...args: string[]
  ) => Promise<{ code: number; stdout: string; stderr: string }>;
  /** The checkpoints kept, as the store lists them. */
  kept: () => Promise<string[]>;
}

const dirs: string[] = [];

beforeEach(() => {
  clock = T0;
  process.exitCode = undefined;
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.mocked(getJsforceConnection).mockReset();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

function harness(
  options: {
    org?: CliTestOrg;
    production?: boolean;
    /** What a request becomes on its way to the handler: one another window answers first. */
    sending?: (request: PanelRequest) => PanelRequest;
    /**
     * What the org runs as a rewind writes, in place of a Tooling API that
     * answers nothing: the same at each read, or what each read answers.
     */
    automation?: ForgeTargetAutomation | (() => ForgeTargetAutomation);
    /** The requests connecting the org sends it: `sf`'s, and those that check its session. */
    connecting?: number;
    /** Whether the first connection the act reads through is checked before it is handed over, as the product's is. */
    checking?: boolean;
  } = {},
): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-checkpoint-cli-'));
  dirs.push(dir);
  const storeDir = join(dir, 'store');
  const locksDir = join(dir, 'locks');
  const opened = openCheckpointStore({ root: storeDir, locksDir });
  if ('refusal' in opened) throw new Error(`no store: ${opened.refusal.reason}`);
  const org = options.org ?? new CliTestOrg();
  const connected: string[] = [];
  let organizationId = ORG_ID;
  let hook: (soql: string) => void = () => undefined;
  let checked = false;
  vi.mocked(getJsforceConnection).mockImplementation(async () => {
    const conn = connectionOf(org, (soql) => hook(soql)) as never;
    if (options.checking && !checked) {
      checked = true;
      await connectionCheck(conn, () =>
        (conn as { request(url: string): Promise<unknown> })
          .request('/services/data/v62.0')
          .catch(() => undefined),
      );
    }
    // Counted for the command under way, as the product's own is.
    tallyInForce()?.count(conn);
    return conn;
  });

  // The product's host, but for its `connect`, whose `sf` session and
  // identity query reach past this machine: the org is registered as the
  // host's own connect registers it, typed from what it says it is.
  const createHost = (hostOptions: PanelHostOptions): PanelHost => {
    let wiring: PanelHostWiring | undefined;
    const host = createPanelHost({
      ...hostOptions,
      compose: (built) => {
        hostOptions.compose?.(built);
        wiring = built;
        const { automation } = options;
        if (automation) {
          (
            built.handlers as unknown as {
              checkpointHandler: {
                setTargetAutomation: (reader: { read: () => Promise<unknown> }) => void;
              };
            }
          ).checkpointHandler.setTargetAutomation({
            read: () =>
              Promise.resolve(typeof automation === 'function' ? automation() : automation),
          });
        }
      },
    });
    return {
      get posted() {
        return host.posted;
      },
      request: (request) => host.request(options.sending?.(request) ?? request),
      connect: async (alias) => {
        connected.push(alias);
        commandRequests().add(options.connecting ?? 0);
        const session = {
          alias,
          username: 'tester@example.com',
          instanceUrl: 'https://example.my.salesforce.com',
          accessToken: 'not-a-token',
        };
        const registered = orgFromIdentity(session, {
          userId: '005000000000001AAA',
          username: session.username,
          displayName: 'Tester',
          orgId: organizationId,
          orgName: 'Example',
          orgType: options.production ? 'Enterprise Edition' : 'Developer Edition',
          isSandbox: false,
        });
        if (!wiring) throw new Error('The host built no handlers.');
        await wiring.orgRegistry.saveOrg(registered, {
          loginUrl: session.instanceUrl,
          instanceUrl: session.instanceUrl,
          accessToken: session.accessToken,
          username: session.username,
        });
        return registered;
      },
    };
  };

  const runIn = async (store: string, ...args: string[]) => {
    let stdout = '';
    let stderr = '';
    let exited: number | undefined;
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
      stdout += chunk;
      return true;
    }) as never);
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      exited = code;
      throw new Error(`exit ${code}`);
    }) as never);
    process.exitCode = undefined;
    try {
      await main(['node', 'sandforge-checkpoint.ts', ...args, '--store', store], {
        createHost,
        locksDir,
      });
    } catch (thrown: unknown) {
      if (exited === undefined) throw thrown;
    } finally {
      out.mockRestore();
      err.mockRestore();
      exit.mockRestore();
    }
    const code = exited ?? Number(process.exitCode ?? 0);
    process.exitCode = undefined;
    return { code, stdout, stderr };
  };
  const run = (...args: string[]) => runIn(storeDir, ...args);

  return {
    org,
    store: opened.store,
    storeDir,
    connected,
    answersAs: (next) => {
      organizationId = next;
    },
    onQuery: (next) => {
      hook = next;
    },
    run,
    runIn,
    kept: async () => (await opened.store.list()).map((entry) => entry.checkpointId),
  };
}

/** Take a checkpoint through the command, and give back what it kept. */
async function taken(h: Harness, ...flags: string[]): Promise<OrgCheckpoint> {
  const { code, stdout } = await h.run('take', '--org', 'DEV-SB', '--json', ...flags);
  expect(code).toBe(0);
  return (JSON.parse(stdout) as { checkpoint: OrgCheckpoint }).checkpoint;
}

describe('sandforge-checkpoint take', () => {
  it('takes a checkpoint through the page’s handler, keeps it in the store, and answers with it', async () => {
    const h = harness();

    const { code, stdout, stderr } = await h.run(
      'take',
      '--org',
      'DEV-SB',
      '--name',
      'Before UAT',
      '--json',
    );

    expect(code).toBe(0);
    const { checkpoint } = JSON.parse(stdout) as { checkpoint: OrgCheckpoint };
    expect(checkpoint).toMatchObject({
      name: 'Before UAT',
      status: 'ready',
      org: { organizationId: ORG_ID, alias: 'DEV-SB', tier: 'developer' },
      ignoredFields: [],
    });
    expect(checkpoint.objects.map((object) => object.objectApiName).sort()).toEqual([
      'Account',
      'Case',
    ]);
    expect(await h.kept()).toEqual([checkpoint.checkpointId]);
    // Its progress came as it went, on stderr with --json.
    expect(stderr).toContain('Checking DEV-SB');
    expect(stderr).toContain(
      `taken 'Before UAT' (${checkpoint.checkpointId}) of DEV-SB: 3 records in 2 objects`,
    );
    expect(stderr).toContain(
      "  it holds the records' values unencrypted, in files only you can read: ",
    );
  });

  it('says, on stderr and under notes, that git may commit the store in a home folder kept in git, until the line it gives is added', async () => {
    const h = harness();
    const home = realpathSync(dirname(h.storeDir));
    mkdirSync(join(home, '.git'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    try {
      const first = await h.run('take', '--org', 'DEV-SB', '--json');
      expect(first.code).toBe(0);
      const { notes } = JSON.parse(first.stdout) as { notes?: string[] };
      expect(notes?.[0]).toContain(`Add /store/ to ${join(home, '.gitignore')}`);
      expect(first.stderr).toContain(`warning: ${notes?.[0]}\n`);

      writeFileSync(join(home, '.gitignore'), '/store/\n');
      const next = await h.run('take', '--org', 'DEV-SB', '--json');
      expect(next.code).toBe(0);
      expect(JSON.parse(next.stdout)).not.toHaveProperty('notes');
      expect(next.stderr).not.toContain('git may commit');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('answers with the requests the take sent the org, phase by phase, beside what it estimated before reading a record', async () => {
    const h = harness();

    const { code, stdout, stderr } = await h.run('take', '--org', 'DEV-SB', '--json');

    expect(code).toBe(0);
    const answer = JSON.parse(stdout) as {
      checkpoint: OrgCheckpoint;
      requests: { total: number; byPhase: Record<string, number> };
      estimate: { apiRequests: number; requestsByPhase: Record<string, number> };
    };
    expect(Object.keys(answer).sort()).toEqual(['checkpoint', 'estimate', 'requests']);
    const phases = ['guard', 'scope', 'start', 'counts', 'bin', 'snapshot', 'stability'];
    expect(Object.keys(answer.requests.byPhase)).toEqual(phases);
    expect(Object.keys(answer.estimate.requestsByPhase)).toEqual(phases);
    expect(answer.requests.total).toBe(
      Object.values(answer.requests.byPhase).reduce((total, sent) => total + sent, 0),
    );
    expect(answer.estimate.apiRequests).toBe(
      Object.values(answer.estimate.requestsByPhase).reduce((total, said) => total + said, 0),
    );
    // The composites of counts and of the recycle bin's reads go through the
    // connection's requests, as jsforce's do: one of counts, one of what the
    // next phases read of the objects holding records, and one of the bin's
    // reads, as estimated.
    expect(answer.requests.byPhase).toMatchObject({ counts: 2, bin: 1 });
    expect(answer.estimate.requestsByPhase).toMatchObject({ counts: 2, bin: 1 });
    expect(stderr).toMatch(/ {2}sent \d+ API requests to the org, about \d+ estimated: guard /);
  });

  it('estimates the check of the connection it reads through among those that connect the org', async () => {
    const checked = { connecting: 4, checking: true };

    const before = await harness(checked).run('take', '--org', 'DEV-SB', '--estimate', '--json');
    const { stdout, stderr } = await harness(checked).run('take', '--org', 'DEV-SB', '--json');

    type Phases = { connection: number };
    const { estimate } = JSON.parse(before.stdout) as { estimate: { requestsByPhase: Phases } };
    const taken = JSON.parse(stdout) as {
      requests: { byPhase: Phases };
      estimate: { requestsByPhase: Phases };
    };
    expect(taken.requests.byPhase.connection).toBe(5);
    expect(taken.estimate.requestsByPhase.connection).toBe(5);
    expect(estimate.requestsByPhase.connection).toBe(5);
    expect(stderr).toContain('estimated: connection 5, guard ');
  });

  it('estimates every request it sends the org, those that connect it among them, with --estimate and as it takes', async () => {
    const h = harness({ connecting: 5 });
    type Estimate = { apiRequests: number; requestsByPhase: Record<string, number> };

    const before = await h.run('take', '--org', 'DEV-SB', '--estimate', '--json');
    const { code, stdout, stderr } = await h.run('take', '--org', 'DEV-SB', '--json');

    expect(code).toBe(0);
    const answer = JSON.parse(stdout) as {
      requests: { total: number; byPhase: Record<string, number> };
      estimate: Estimate;
    };
    const { estimate } = JSON.parse(before.stdout) as { estimate: Estimate };
    expect(answer.requests.byPhase.connection).toBe(5);
    expect(estimate.requestsByPhase).toEqual(answer.estimate.requestsByPhase);
    for (const [phase, sent] of Object.entries(answer.requests.byPhase)) {
      expect(estimate.requestsByPhase[phase], phase).toBeGreaterThanOrEqual(sent);
    }
    expect(estimate.apiRequests).toBe(
      Object.values(estimate.requestsByPhase).reduce((total, said) => total + said, 0),
    );
    expect(estimate.apiRequests).toBeGreaterThanOrEqual(answer.requests.total);
    expect(before.stderr).toContain(`about ${estimate.apiRequests} API requests of `);
    expect(stderr).toContain(
      `sent ${answer.requests.total} API requests to the org, about ${estimate.apiRequests} ` +
        'estimated: connection 5, guard ',
    );
  });

  it('says what a take would hold and cost with --estimate, reading no record and keeping nothing', async () => {
    const h = harness();
    const asked: string[] = [];
    h.onQuery((soql) => asked.push(soql));

    const { code, stdout } = await h.run('take', '--org', 'DEV-SB', '--estimate', '--json');

    expect(code).toBe(0);
    const scope = JSON.parse(stdout) as Record<string, unknown>;
    expect(Object.keys(scope).sort()).toEqual([
      'customSettings',
      'estimate',
      'files',
      'leftOut',
      'mode',
      'objects',
    ]);
    expect(scope).toMatchObject({
      mode: 'everything',
      estimate: { records: 3, apiRequestsLeft: 14_900 },
    });
    // The custom settings to pick from: the memory org lists none.
    expect(scope.customSettings).toEqual([]);
    // What it would hold of the org's files, as the handler answers it: the
    // memory org has no file, and its user no Query All Files.
    expect(scope.files).toEqual({ held: false, queryAllFiles: false, addedToPicked: [] });
    expect(asked.filter((soql) => /SELECT Id, SystemModstamp/.test(soql))).toEqual([]);
    expect(await h.kept()).toEqual([]);
  });

  it('refuses a production org with the checkpoint guard’s words, exit 1, keeping nothing', async () => {
    const h = harness({
      org: new CliTestOrg({ sandbox: false, edition: 'Enterprise Edition' }),
      production: true,
    });

    const { code, stdout, stderr } = await h.run('take', '--org', 'PROD', '--json');

    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toEqual({
      refusal: {
        code: 'PRODUCTION',
        message: expect.stringContaining(
          'SandForge never takes a checkpoint of, or rewinds, a production org',
        ) as unknown,
      },
    });
    expect(stderr).toContain('production org');
    expect(await h.kept()).toEqual([]);

    // Its estimate is refused alike, exit 1.
    const estimate = await h.run('take', '--org', 'PROD', '--estimate', '--json');
    expect(estimate.code).toBe(1);
    expect((JSON.parse(estimate.stdout) as { refusal: { code: string } }).refusal.code).toBe(
      'PRODUCTION',
    );
  });

  it('prints the refusal alone of an estimate refused before its scope is read, and no estimate in its JSON', async () => {
    // Run as a Standard User, the estimate printed "would keep 0 objects …
    // about 0 API requests of the 0 left today" above its refusal.
    const org = new CliTestOrg();
    org.add('UserPermissionAccess', {
      Id: '0Up000000000001AAA',
      PermissionsViewAllData: false,
      PermissionsModifyAllData: false,
      PermissionsViewEncryptedData: false,
    });
    const h = harness({ org });

    const said = await h.run('take', '--org', 'DEV-SB', '--estimate');
    expect(said.code).toBe(1);
    expect(said.stdout.trim().split('\n')).toEqual([
      expect.stringMatching(
        /^refused: A checkpoint needs a user with View All Data and Modify All Data/,
      ),
    ]);

    const json = await h.run('take', '--org', 'DEV-SB', '--estimate', '--json');
    expect(json.code).toBe(1);
    expect(JSON.parse(json.stdout)).toEqual({
      mode: 'everything',
      refusal: { code: 'PERMISSIONS', message: expect.any(String) as unknown },
    });
    expect(await h.kept()).toEqual([]);
  });

  it('keeps the estimate of a take refused once its scope is counted, which the refusal is about', async () => {
    const h = harness();

    const said = await h.run('take', '--org', 'DEV-SB', '--estimate', '--max-total', '2');

    expect(said.code).toBe(1);
    expect(said.stdout).toMatch(/would keep 2 objects .*about 3 records/);
    expect(said.stdout).toMatch(/about \d+ API requests of the 14,?900 left today/);
    expect(said.stdout).toContain('refused: The objects this checkpoint would keep hold 3 records');
  });

  it('refuses a take past --max-total before reading a record, and takes one that leaves out what it is told', async () => {
    const h = harness();

    const past = await h.run('take', '--org', 'DEV-SB', '--max-total', '2', '--json');
    expect(past.code).toBe(1);
    expect(JSON.parse(past.stdout)).toMatchObject({ refusal: { code: 'TOO_MANY_RECORDS' } });
    expect(await h.kept()).toEqual([]);

    const checkpoint = await taken(h, '--max-total', '2', '--exclude-object', 'Case');
    expect(checkpoint.objects.map((object) => object.objectApiName)).toEqual(['Account']);
    expect(checkpoint.scope.leftOut).toContainEqual({
      objectApiName: 'Case',
      code: 'excludedByUser',
      reason: 'Left out as asked.',
    });
  });

  it('prints, past its limit, a --max-total that takes the checkpoint when the line is run again, and names --exclude-object', async () => {
    // Past --max-total 3000, Contact (3542) and its relations (3473) were left
    // out and the rest, 3887, still refused: "--max-total 3542 or more holds
    // it", run again, met a second refusal for the 10902 records of all of
    // them. Here, past 2: Account (3) is left out, Case and Contact (2 each)
    // still refused.
    const org = new ThreeObjectOrg();
    const h = harness({ org });

    const estimate = await h.run('take', '--org', 'DEV-SB', '--estimate', '--max-total', '2');
    const real = await h.run('take', '--org', 'DEV-SB', '--max-total', '2');

    expect(estimate.code).toBe(1);
    expect(real.code).toBe(1);
    const refusal = /^refused: .*$/m.exec(estimate.stdout)?.[0] ?? '';
    expect(refusal).toContain('--exclude-object <ApiName>');
    expect(real.stderr).toContain('--exclude-object <ApiName>');
    const printed = /--max-total (\d+)/.exec(refusal)?.[1];
    const printedByTake = /--max-total (\d+)/.exec(real.stderr)?.[1];
    expect(printedByTake).toBe(printed);
    const forAccount = /^ {2}left out: Account — .*--max-total (\d+)/m.exec(estimate.stdout)?.[1];
    expect(await h.kept()).toEqual([]);

    // Each line printed, run again, holds what it said it holds.
    const again = await h.run(
      'take',
      '--org',
      'DEV-SB',
      '--estimate',
      '--max-total',
      `${forAccount}`,
    );
    expect(again.code).toBe(0);
    expect(again.stdout).not.toMatch(/left out: Account/);
    const checkpoint = await taken(h, '--max-total', `${printed}`);
    expect(checkpoint.objects.map((object) => object.objectApiName).sort()).toEqual([
      'Account',
      'Case',
      'Contact',
    ]);
  });

  it('holds, picked with the contacts, the relation the platform writes with each: a rewind takes back the contacts and accounts made since, none kept outside it', async () => {
    // Taken before a run of accounts and contacts, a checkpoint left out the
    // relation the platform wrote with each contact: the rewind its line
    // gave deleted nothing, every contact and account "kept, unless
    // --accept-outside".
    const quiet: ForgeTargetAutomation = {
      objectsRead: ['Account', 'Contact', 'AccountContactRelation'],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 0,
      requests: 0,
    };
    const h = harness({ org: new RelationsOrg(), automation: quiet });
    const checkpoint = await taken(
      h,
      '--name',
      'Before the run',
      '--object',
      'Account',
      '--object',
      'Contact',
    );
    clock = T0 + 60_000;
    h.org.add('Account', {
      Id: id('001', 3),
      Name: 'Made by the run',
      LastModifiedById: COLLEAGUE,
    });
    h.org.add('Contact', {
      Id: id('003', 1),
      LastName: 'Lee',
      AccountId: id('001', 3),
      LastModifiedById: COLLEAGUE,
    });
    h.org.add('AccountContactRelation', {
      Id: id('07k', 1),
      AccountId: id('001', 3),
      ContactId: id('003', 1),
      LastModifiedById: COLLEAGUE,
    });
    clock = T0 + 120_000;

    const dry = await h.run('rewind', '--org', 'DEV-SB', '--dry-run', '--json');
    expect(dry.code, dry.stderr).toBe(0);
    expect(JSON.parse(dry.stdout)).not.toHaveProperty('kept');
    expect(dry.stderr).not.toContain('unless --accept-outside');
    expect(dry.stderr.trimEnd().split('\n').slice(-3)).toEqual([
      'A real run would go. It asks you to type DEV-SB before it writes: in CI, add --yes.',
      'To run it:',
      expect.stringMatching(/ rewind --org DEV-SB --json --store \S+$/),
    ]);

    const rewound = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before the run',
      '--yes',
    );
    expect(rewound.code, rewound.stderr).toBe(0);
    expect(h.org.all('Account').map((row) => row.Id)).not.toContain(id('001', 3));
    expect(h.org.all('Contact')).toEqual([]);
    expect(h.org.all('AccountContactRelation')).toEqual([]);
    expect(checkpoint.objects.map((object) => object.objectApiName)).toContain(
      'AccountContactRelation',
    );
  });

  it('keeps the fields not to compare it is given, and the days it is kept', async () => {
    const h = harness();

    const checkpoint = await taken(h, '--ignore-field', 'Case.Subject', '--keep-days', '0');

    expect(checkpoint.ignoredFields).toEqual(['Case.Subject']);
    expect(checkpoint.expiresAt).toBeNull();
  });

  it('stops a take at Ctrl-C between two reads, keeps nothing, and exits 130', async () => {
    const h = harness();
    h.onQuery((soql) => {
      if (/^SELECT Id, SystemModstamp, CreatedDate/.test(soql)) process.emit('SIGINT');
    });

    const { code, stdout, stderr } = await h.run('take', '--org', 'DEV-SB', '--json');

    expect(code).toBe(130);
    expect(JSON.parse(stdout)).toMatchObject({ refusal: { code: 'CANCELLED' } });
    expect(stderr).toContain('interrupted: the take stops after the read under way');
    expect(await h.kept()).toEqual([]);
  });

  it('stops a take at a SIGTERM the same way, exits 143, and says a second signal ends it, where nobody is there to press Ctrl-C', async () => {
    const h = harness();
    h.onQuery((soql) => {
      if (/^SELECT Id, SystemModstamp, CreatedDate/.test(soql)) process.emit('SIGTERM');
    });

    const { code, stderr } = await h.run('take', '--org', 'DEV-SB', '--json');

    expect(code).toBe(143);
    expect(stderr).toMatch(
      /interrupted: the take stops after the read under way[^\n]* \(a second signal ends it at once\)\n/,
    );
    expect(stderr).not.toContain('Ctrl-C again');
    expect(await h.kept()).toEqual([]);
  });
});

describe('sandforge-checkpoint list', () => {
  it('lists the store from this machine alone, with or without --org, and contacts no org', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    const before = { connected: h.connected.length, requests: h.org.requests + h.org.soapCalls };
    const connections = vi.mocked(getJsforceConnection).mock.calls.length;

    const all = await h.run('list', '--json');
    const ofOrg = await h.run('list', '--org', 'DEV-SB', '--json');
    const ofAnother = await h.run('list', '--org', 'OTHER', '--json');
    const said = await h.run('list', '--org', 'DEV-SB');

    expect(all.code).toBe(0);
    const listed = JSON.parse(all.stdout) as Array<Record<string, unknown>>;
    expect(listed).toEqual([
      {
        id: checkpoint.checkpointId,
        name: 'Before UAT',
        org: 'DEV-SB',
        // The folder it is filed under: the org's id in its 18-character form.
        organizationId: h.store.folderOf(ORG_ID, checkpoint.checkpointId).organizationId,
        takenAt: checkpoint.takenAt,
        records: 3,
        bytes: checkpoint.bytes,
        expiresAt: checkpoint.expiresAt,
        expiresSoon: false,
        scratchExpiresSoon: false,
        binReachSince: null,
        valid: true,
      },
    ]);
    expect(JSON.parse(ofOrg.stdout)).toEqual(listed);
    expect(JSON.parse(ofAnother.stdout)).toEqual([]);
    expect(said.stdout).toContain(`${checkpoint.checkpointId}  'Before UAT'  DEV-SB  taken`);
    expect(h.connected.length).toBe(before.connected);
    expect(h.org.requests + h.org.soapCalls).toBe(before.requests);
    expect(vi.mocked(getJsforceConnection).mock.calls.length).toBe(connections);
  });

  it('names what lifts a store it cannot use: another folder with --store', async () => {
    const h = harness();
    const file = join(h.storeDir, 'not-a-folder');
    writeFileSync(file, 'x');

    const { code, stderr, stdout } = await h.runIn(file, 'list', '--json');

    expect(code).toBe(1);
    expect(stderr).toBe(
      `The checkpoints cannot be kept in ${file}: it is a file, not a folder. --store <folder> ` +
        'names a folder for them, or move the file away.\n',
    );
    expect(JSON.parse(stdout)).toMatchObject({ refusal: { code: 'STORE_REFUSED' } });
  });

  it('says where a checkpoint it does not find may be kept, and how each place is read', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');

    const { code, stderr } = await h.run('preview', '--org', 'DEV-SB', '--checkpoint', 'nightly');

    expect(code).toBe(1);
    expect(stderr).toContain("No checkpoint of DEV-SB named 'nightly' is kept in the folder read.");
    expect(stderr).toContain(
      '"pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts list --org DEV-SB" names ' +
        'those it holds. One kept in another folder is read with --store <folder>, or with ' +
        'SANDFORGE_JOURNAL_DIR set as when it was taken — in a CI job, a folder its cache ' +
        'restores; one taken on another machine comes here by export there, then import here.',
    );
  });

  it('removes the checkpoints past their date as it starts, naming each', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    await h.store.update(checkpoint.checkpointId, (kept) => ({
      ...kept,
      expiresAt: '2026-10-01T00:00:00.000Z',
    }));

    const { code, stdout } = await h.run('list');

    expect(code).toBe(0);
    expect(stdout).toContain("Deleted checkpoint 'Before UAT' of DEV-SB");
    expect(stdout).toContain('No checkpoint is kept in');
    expect(await h.kept()).toEqual([]);
  });

  it('says of an org the store keeps no checkpoint of that it keeps those of another, which list names', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');

    const other = await h.run('list', '--org', 'OTHER-SB');
    const all = await h.run('list');

    expect(other.code).toBe(0);
    expect(other.stdout).toMatch(
      /^No checkpoint of OTHER-SB is kept in .+, which keeps 1 of another org: ".+ list" names it\./m,
    );
    expect(other.stdout).not.toContain('No checkpoint is kept in');
    expect(all.stdout).toContain("'Before UAT'  DEV-SB");
  });
});

describe('sandforge-checkpoint preview', () => {
  it('previews a rewind: the three numbers of what changed since, exit 3 with --fail-on-change', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    // The 60-second demo: one record created, two changed and one deleted.
    clock = T0 + 60_000;
    h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, COLLEAGUE);
    h.org.edit('Account', id('001', 2), { Name: 'Renamed too' }, COLLEAGUE);
    h.org.add('Case', { Id: id('500', 2), Subject: 'New', LastModifiedById: COLLEAGUE });
    await h.org.destroy('Case', [id('500', 1)]);
    clock = T0 + 120_000;

    const failing = await h.run('preview', '--org', 'DEV-SB', '--fail-on-change', '--json');
    const plain = await h.run('preview', '--org', 'DEV-SB', '--checkpoint', 'Before UAT');

    expect(failing.code).toBe(3);
    const answer = JSON.parse(failing.stdout) as Record<string, unknown>;
    expect(answer).toMatchObject({
      checkpoint: {
        id: checkpoint.checkpointId,
        name: 'Before UAT',
        takenAt: checkpoint.takenAt,
        org: 'DEV-SB',
      },
      toDelete: 1,
      toGiveBack: 2,
      toBringBack: 1,
      differs: true,
      diff: { checkpointId: checkpoint.checkpointId },
      estimate: { apiRequestsLeft: 14_900 },
    });
    expect(Object.keys(answer)).toEqual(
      expect.arrayContaining(['checkpoint', 'diff', 'estimate', 'differs']),
    );
    expect(plain.code).toBe(0);
    expect(plain.stdout).toContain('  1 to delete · 2 to give back · 1 to bring back');
  });

  it('says there is nothing to rewind in an org as it was, and exits 0 with --fail-on-change', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    clock = T0 + 120_000;

    const { code, stdout } = await h.run('preview', '--org', 'DEV-SB', '--fail-on-change');

    expect(code).toBe(0);
    expect(stdout).toContain(
      "DEV-SB is as it was at 'Before UAT' among the objects and fields it holds: nothing to rewind.",
    );
  });

  it('exits 0 with --fail-on-change for a field set aside with --ignore-field and deleted since: it is not compared, and the org is as it was', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    const aside = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--ignore-field',
      'Case.Subject',
      '--dry-run',
    );
    expect(aside.code).toBe(0);
    // A case saved since, on the same values, so its object is described
    // again; then an admin deletes the field set aside.
    clock = T0 + 60_000;
    h.org.edit('Case', id('500', 1), { Subject: 'Broken' }, COLLEAGUE);
    h.org.changeSchema('Case', STAMP_FIELDS);
    clock = T0 + 120_000;

    const { code, stdout } = await h.run('preview', '--org', 'DEV-SB', '--fail-on-change');

    expect(code, stdout).toBe(0);
    expect(stdout).toContain(
      "DEV-SB is as it was at 'Before UAT' among the objects and fields compared: nothing to rewind.",
    );
    expect(stdout).toContain(
      'touched since but holding their checkpoint values in the fields compared: Case 1',
    );
    // Said as what the user chose, never as a field to restore before a rewind.
    expect(stdout).toContain('not compared (you chose): Case.Subject');
    expect(stdout).not.toContain('deleted since');
  });

  it('says of the records a masking wrote over since that they hold their checkpoint values in the fields compared, never whole', async () => {
    const h = harness();
    clock = LONG_AGO;
    const masked = Array.from({ length: 12 }, (_, n) => id('500', 11 + n));
    for (const one of masked) h.org.add('Case', { Id: one, Subject: 'jane@acme.example' });
    clock = T0;
    await taken(h, '--name', 'Before UAT');
    clock = T0 + 60_000;
    for (const one of masked) h.org.edit('Case', one, { Subject: 'ash@example.com' }, COLLEAGUE);
    // An account saved since on the same values: every field of it was compared.
    h.org.edit('Account', id('001', 1), { Name: 'Northwind' }, COLLEAGUE);
    await markDataChange(
      ORG_ID,
      { kind: 'masked', fields: ['Case.Subject'] },
      { root: h.store.root, now: new Date(clock) },
    );
    clock = T0 + 120_000;

    const { code, stdout } = await h.run('preview', '--org', 'DEV-SB', '--fail-on-change');

    expect(code, stdout).toBe(0);
    const lines = stdout.split('\n');
    expect(lines).toContain('  touched since but holding their checkpoint values: Account 1');
    expect(lines).toContain(
      '  touched since but holding their checkpoint values in the fields compared: Case 12',
    );
    expect(stdout).toContain(
      "DEV-SB is as it was at 'Before UAT' among the objects and fields compared: nothing to rewind.",
    );
  });

  it('refuses the preview of a checkpoint the org it now answers as was not taken of, reading no record', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    h.answersAs(REFRESHED_ORG_ID);
    const sent = h.org.requests + h.org.soapCalls;

    const { code, stdout } = await h.run('preview', '--org', 'DEV-SB', '--json');

    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toEqual({
      refusal: {
        code: 'OTHER_ORG',
        message: expect.stringContaining(
          "DEV-SB answers as another org than the one 'Before UAT' was taken of",
        ) as unknown,
      },
    });
    expect(h.org.requests + h.org.soapCalls).toBe(sent);
  });

  it('refuses, without reaching the org, a checkpoint it does not keep and one of an expired scratch org', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    const connected = h.connected.length;

    const unknown = await h.run('preview', '--org', 'DEV-SB', '--checkpoint', 'nightly', '--json');
    expect(unknown.code).toBe(1);
    expect(JSON.parse(unknown.stdout)).toMatchObject({ refusal: { code: 'NOT_FOUND' } });

    await h.store.update(checkpoint.checkpointId, (kept) => ({
      ...kept,
      org: { ...kept.org, tier: 'scratch', scratchExpiresAt: '2026-10-01' },
    }));
    const expired = await h.run('preview', '--org', 'DEV-SB', '--json');
    expect(expired.code).toBe(1);
    expect(JSON.parse(expired.stdout)).toMatchObject({ refusal: { code: 'SCRATCH_EXPIRED' } });
    expect(h.connected.length).toBe(connected);
  });

  it('asks for the id of a name two checkpoints have, exit 2 and nothing on stdout', async () => {
    const h = harness();
    await taken(h, '--name', 'baseline');
    await taken(h, '--name', 'baseline');

    const { code, stdout, stderr } = await h.run(
      'preview',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'baseline',
      '--json',
    );

    expect(code).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toContain("2 checkpoints of DEV-SB are named 'baseline'");
  });

  it('names the refusal a rewind without --accept-recreate meets of a record the recycle bin no longer gives back, in the code and words the rewind is refused with; the rewind makes it again with the flag', async () => {
    // Live, a contact deleted on its own, then the account it had been moved
    // under: the preview said "1 to make again" and no refusal, and a rewind
    // through MCP was refused RECREATE, the parameter that lifts it named nowhere.
    const quiet: ForgeTargetAutomation = {
      objectsRead: ['Account', 'Case'],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 0,
      requests: 0,
    };
    const h = harness({ automation: quiet });
    await taken(h, '--name', 'Before UAT');
    clock = T0 + 60_000;
    h.org.trash('Case', id('500', 1), COLLEAGUE);
    h.org.purge(id('500', 1));
    clock = T0 + 120_000;
    const before = stateOf(h.org);
    const refusal =
      '1 Case record(s) deleted since are no longer in the recycle bin, or Salesforce keeps them ' +
      'there for good: this rewind makes them again from the checkpoint, with new Ids. Anything ' +
      'outside Salesforce that names their old Ids — an integration, a link, a report filter — no ' +
      'longer finds them. Rewind refused; give --accept-recreate to rewind all the same. No ' +
      'record was written.';

    const preview = await h.run(
      'preview',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--json',
    );

    expect(preview.code, preview.stderr).toBe(0);
    expect(JSON.parse(preview.stdout)).toMatchObject({
      toRecreate: 1,
      refusal: { code: 'RECREATE', message: refusal },
    });
    expect(preview.stderr).toContain(`  a rewind now would be refused (RECREATE): ${refusal}\n`);

    const line = ['rewind', '--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--yes', '--json'];
    const refused = await h.run(...line);

    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout)).toEqual({ refusal: { code: 'RECREATE', message: refusal } });
    expect(stateOf(h.org)).toEqual(before);

    const remade = await h.run(...line, '--accept-recreate');

    expect(remade.code, remade.stderr).toBe(0);
    expect(h.org.creates.map((each) => each.objectApiName)).toEqual(['Case']);
    expect(h.org.all('Case').map((row) => row.Subject)).toEqual(['Broken']);
  });

  it('names every refusal a rewind given no flag meets, in the order and words rewind --dry-run gives them, its automation and the emails the org delivers after the records it makes again; its JSON the first', async () => {
    // A flow that emails an account's owner as it is updated, that nothing keeps quiet.
    const h = harness({
      automation: {
        objectsRead: ['Account', 'Case'],
        objects: [
          {
            objectApiName: 'Account',
            flows: [
              {
                apiName: 'Welcome',
                label: 'Welcome',
                timing: 'afterSave',
                startsOn: 'update',
                condition: 'read',
                permissions: [],
                messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
              },
            ],
            triggers: [],
          },
        ],
        unread: [],
        conditionsNotRead: 0,
        conditionsBound: 0,
        requests: 0,
      },
    });
    await taken(h, '--name', 'Before UAT');
    demo(h);
    h.org.purge(id('500', 1));
    h.org.anonymousApex = { compiled: true, success: true };
    const before = stateOf(h.org);
    const line = ['--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--json'];

    const preview = await h.run('preview', ...line);
    const dry = await h.run('rewind', ...line, '--dry-run');

    // The rewind with the same line ends on 1, and its dry run ended on 0. A
    // preview takes none of a rewind's flags: it compares, whatever it finds.
    expect(preview.code, preview.stderr).toBe(0);
    expect(dry.code, dry.stderr).toBe(1);
    const { wouldBeRefused, wouldBeRefusedCodes } = JSON.parse(dry.stdout) as {
      wouldBeRefused: string[];
      wouldBeRefusedCodes: string[];
    };
    expect(wouldBeRefusedCodes).toEqual(['RECREATE', 'AUTOMATION', 'EMAILS_DELIVERED']);
    expect(dry.stderr.trimEnd().split('\n').at(-1)).toBe(
      'A real run would be refused, 3 reasons, said above: RECREATE, AUTOMATION, EMAILS_DELIVERED.',
    );
    const said = preview.stderr
      .split('\n')
      .filter((each) => each.startsWith('  a rewind now would be refused ('))
      .map((each) => each.replace(/^ {2}a rewind now would be refused /, 'refused '));
    expect(said).toEqual(wouldBeRefused);
    const answer = JSON.parse(preview.stdout) as { refusal: { code: string; message: string } };
    expect(`refused (${answer.refusal.code}): ${answer.refusal.message}`).toBe(wouldBeRefused[0]);
    expect(answer).not.toHaveProperty('wouldBeRefused');
    expect(stateOf(h.org)).toEqual(before);
  });
});

describe('sandforge-checkpoint delete', () => {
  it('deletes a checkpoint from this machine on --yes, the org untouched', async () => {
    const h = harness();
    const first = await taken(h, '--name', 'Before UAT');
    const second = await taken(h, '--name', 'Before demo');
    const connected = h.connected.length;
    const sent = h.org.requests + h.org.soapCalls;

    const one = await h.run(
      'delete',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--json',
    );
    expect(one.code).toBe(0);
    expect(JSON.parse(one.stdout)).toEqual({ deleted: [first.checkpointId], kept: [] });
    expect(await h.kept()).toEqual([second.checkpointId]);

    const all = await h.run('delete', '--org', 'DEV-SB', '--all', '--yes');
    expect(all.code).toBe(0);
    expect(all.stdout).toContain(`deleted 'Before demo' (${second.checkpointId})`);
    expect(await h.kept()).toEqual([]);
    expect(h.connected.length).toBe(connected);
    expect(h.org.requests + h.org.soapCalls).toBe(sent);
  });

  it('asks before it deletes, and with no terminal to answer stops, exit 2, deleting nothing', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');

    const { code, stderr } = await h.run('delete', '--org', 'DEV-SB');

    expect(code).toBe(2);
    expect(stderr).toContain(
      `Delete 'Before UAT' (${checkpoint.checkpointId}), taken ${checkpoint.takenAt.slice(0, 10)}`,
    );
    expect(stderr).toContain('DEV-SB can no longer be rewound to it. The org is not touched.');
    expect(stderr).toContain('give --yes');
    expect(await h.kept()).toEqual([checkpoint.checkpointId]);
  });

  it('keeps a checkpoint while a rewind of its org holds the lock, exit 1, and says so', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    const held = h.store.lock(ORG_ID, 'rewind', checkpoint.checkpointId);
    if (!('lock' in held)) throw new Error('lock not taken');
    try {
      const { code, stdout } = await h.run('delete', '--org', 'DEV-SB', '--yes', '--json');
      expect(code).toBe(1);
      expect(JSON.parse(stdout)).toMatchObject({ refusal: { code: 'RUN_WRITING' } });
    } finally {
      held.lock.release();
    }
    expect(await h.kept()).toEqual([checkpoint.checkpointId]);
  });

  it('names a checkpoint the delete did not remove, exit 3 when it removed others', async () => {
    // Another window's rewind takes the lock of the org between the two
    // deletes: the first goes, the second stays.
    const h = harness({
      sending: (request) =>
        request.type === 'checkpoint:delete'
          ? {
              ...request,
              payload: {
                checkpointIds: (request.payload?.checkpointIds as string[]).slice(0, 1),
              },
            }
          : request,
    });
    await taken(h, '--name', 'Before UAT');
    await taken(h, '--name', 'Before demo');
    // Two takes in one second sort by their ids' random ends: the list says which comes first.
    const [first, second] = (await h.store.list()).map((entry) => entry.checkpoint);
    if (!first || !second) throw new Error('two checkpoints not kept');

    const { code, stdout, stderr } = await h.run(
      'delete',
      '--org',
      'DEV-SB',
      '--all',
      '--yes',
      '--json',
    );

    expect(code).toBe(3);
    expect(JSON.parse(stdout)).toEqual({
      deleted: [first.checkpointId],
      kept: [second.checkpointId],
    });
    expect(stderr).toContain(`kept '${second.name}' (${second.checkpointId})`);
    expect(await h.kept()).toEqual([second.checkpointId]);
  });

  it('says there is nothing to delete of an org with no checkpoint, exit 1', async () => {
    const h = harness();

    const { code, stdout } = await h.run('delete', '--org', 'DEV-SB', '--yes', '--json');

    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({ refusal: { code: 'NOT_FOUND' } });
  });
});

// ─── rewind and undo ─────────────────────────────────────────────────────────

/** What the org holds of what the tests compare, live and in the bin: no stamp. */
function stateOf(org: CliTestOrg): Record<string, unknown> {
  const of = (rows: MemoryRow[]) =>
    rows
      .map((row) => ({ Id: row.Id, Name: row.Name ?? null, Subject: row.Subject ?? null }))
      .sort((a, b) => String(a.Id).localeCompare(String(b.Id)));
  return {
    live: { Account: of(org.all('Account')), Case: of(org.all('Case')) },
    bin: { Account: of(org.inBin('Account')), Case: of(org.inBin('Case')) },
  };
}

/** The 60-second demo: one record created, two changed and one deleted, by a colleague. */
function demo(h: Harness): void {
  clock = T0 + 60_000;
  h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, COLLEAGUE);
  h.org.edit('Account', id('001', 2), { Name: 'Renamed too' }, COLLEAGUE);
  h.org.add('Case', { Id: id('500', 2), Subject: 'New', LastModifiedById: COLLEAGUE });
  h.org.trash('Case', id('500', 1), COLLEAGUE);
  clock = T0 + 120_000;
  h.org.ticking = true;
}

/** The rewinds' journals kept of a checkpoint. */
function journalsOf(h: Harness, checkpoint: OrgCheckpoint): string[] {
  const dir = h.store.folderOf(ORG_ID, checkpoint.checkpointId).rewindsDir;
  return existsSync(dir) ? readdirSync(dir) : [];
}

/** The rewind's answer with --json. */
interface RewindJson {
  rewindId: string;
  status: string;
  deleted: { planned: number; done: number; left: number };
  givenBack: { planned: number; done: number; left: number };
  broughtBack: { planned: number; done: number; left: number };
  verify: { differences: number; stable: boolean; passes: number; notCompared: string[] };
  residual: Array<{ object: string; reason: string; by?: string; count: number }>;
  undo?: { until: string; cannot: unknown[] };
  apiRequests: { used: number; leftToday: number };
}

describe('sandforge-checkpoint rewind', () => {
  it('rewinds the org to a named checkpoint with --yes, from the preview it shows: exit 0, the org as the checkpoint holds it, its undo offered', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    const atCheckpoint = stateOf(h.org);
    demo(h);

    const { code, stdout, stderr } = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--json',
    );

    expect(code, stderr).toBe(0);
    expect(stateOf(h.org).live).toEqual(atCheckpoint.live);
    const answer = JSON.parse(stdout) as RewindJson & Record<string, unknown>;
    expect(answer).toMatchObject({
      checkpoint: { id: checkpoint.checkpointId, name: 'Before UAT', org: 'DEV-SB' },
      status: 'success',
      deleted: { done: 1, left: 0 },
      // What the preview counted to give back: the record it brought back,
      // given its checkpoint values as it came back, is counted brought back.
      givenBack: { done: 2, left: 0 },
      broughtBack: { done: 1, left: 0 },
      cannotUndo: [],
      verify: { differences: 0, stable: true, notCompared: [] },
      residual: [],
      unread: [],
    });
    expect(answer.undo?.until).toEqual(expect.any(String));
    expect(Object.keys(answer)).toEqual(
      expect.arrayContaining(['objects', 'apiRequests', 'result', 'rewindId']),
    );
    expect(stderr).toContain('  1 to delete · 2 to give back · 1 to bring back');
    expect(stderr).toContain('  gave 2 record(s) back their checkpoint values\n');
    expect(stderr).toContain(
      "DEV-SB is back at 'Before UAT': read again, nothing differs among the objects and fields it holds.",
    );
    // The command whole, the folder it keeps its checkpoints in with it: run
    // as printed, the undo finds the rewind.
    const undoLine = new RegExp(
      `sooner if the recycle bin fills: (.+ undo --org DEV-SB --checkpoint ${checkpoint.checkpointId} --store .+)$`,
      'm',
    ).exec(stderr)?.[1];
    expect(undoLine).toBe(
      `${commandOf('checkpoint')} undo --org DEV-SB --checkpoint ${checkpoint.checkpointId} ` +
        `--store ${typedWord(h.storeDir)}`,
    );
    const listed = JSON.parse((await h.run('list', '--org', 'DEV-SB', '--json')).stdout) as Array<{
      lastRewind?: { rewindId: string; undoable: boolean };
    }>;
    expect(listed[0]?.lastRewind).toMatchObject({ rewindId: answer.rewindId, undoable: true });
  });

  it('has the resume of a masking sandforge dataops left open mask again what a rewind gives back, then what its undo does, and says so in its lines and its JSON', async () => {
    const h = harness();
    const checkpoint = await taken(h);
    const storeDir = defaultBackupStoreOf();
    mkdirSync(storeDir, { recursive: true });
    // Under another alias of the same org, as the masking was given it.
    const { listed } = openMasking(fileConfigStore(join(storeDir, 'snapshots.json')), storeDir, {
      orgId: 'OTHER-ALIAS',
      organizationId: ORG_ID,
      objectApiName: 'Account',
      field: 'Name',
      lastId: id('001', 1),
      lastActivityAt: new Date(T0 + 24 * 60 * 60_000).toISOString(),
    });
    try {
      demo(h);
      const line = ['--org', 'DEV-SB', '--checkpoint', checkpoint.checkpointId, '--yes'];
      const said =
        'The masking in slices set-1 is still open, and 1 of the records it had handled hold ' +
        'their values again: sandforge dataops anonymize, run again as it was with --resume, ' +
        'masks them, and with --abandon leaves them as they are now.';

      const rewound = await h.run('rewind', ...line, '--accept-automation', '--json');

      expect(rewound.code, rewound.stderr).toBe(0);
      expect(JSON.parse(rewound.stdout)).toMatchObject({ maskingsTold: [said] });
      expect(rewound.stderr).toContain(`  ${said}\n`);
      expect(await listed()).toEqual([id('001', 1)]);

      // On the list already: noted once.
      const undone = await h.run('undo', ...line, '--accept-automation', '--json');

      expect(undone.code, undone.stderr).toBe(0);
      expect(JSON.parse(undone.stdout)).not.toHaveProperty('maskingsTold');
      expect(await listed()).toEqual([id('001', 1)]);
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it('tells a masking left open in another folder of what a rewind and its undo give back once --masking-store names it, and says where it looks when none does', async () => {
    const h = harness();
    const checkpoint = await taken(h);
    const folder = mkdtempSync(join(tmpdir(), 'sandforge-masking-store-'));
    const { listed } = openMasking(fileConfigStore(join(folder, 'snapshots.json')), folder, {
      orgId: 'DEV-SB',
      organizationId: ORG_ID,
      objectApiName: 'Account',
      field: 'Name',
      lastId: id('001', 1),
      lastActivityAt: new Date(T0 + 24 * 60 * 60_000).toISOString(),
    });
    const alone = `  a masking left stopped is looked for in ${defaultBackupStoreOf()} alone: `;
    const line = ['--org', 'DEV-SB', '--checkpoint', checkpoint.checkpointId];
    try {
      demo(h);
      const dry = await h.run('rewind', ...line, '--dry-run', '--accept-automation');
      expect(dry.stdout).toContain(alone);

      const named = ['--masking-store', folder, '--yes', '--accept-automation', '--json'];
      const rewound = await h.run('rewind', ...line, ...named);

      expect(rewound.code, rewound.stderr).toBe(0);
      expect(rewound.stderr).not.toContain(alone);
      expect(JSON.parse(rewound.stdout)).toMatchObject({
        maskingsTold: [expect.stringContaining('The masking in slices set-1 is still open')],
        maskingStores: [defaultBackupStoreOf(), folder],
      });
      expect(await listed()).toEqual([id('001', 1)]);

      const undone = await h.run('undo', ...line, '--yes', '--accept-automation', '--json');
      expect(undone.code, undone.stderr).toBe(0);
      expect(undone.stderr).toContain(alone);
      expect(JSON.parse(undone.stdout)).toMatchObject({ maskingStores: [defaultBackupStoreOf()] });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('asks, with no terminal to answer, stops at its question, exit 2, having written nothing', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    demo(h);
    const before = stateOf(h.org);

    const { code, stderr } = await h.run('rewind', '--org', 'DEV-SB', '--accept-automation');

    expect(code).toBe(2);
    expect(stderr).toContain("Rewind DEV-SB to 'Before UAT': it deletes the 1 record(s) created");
    expect(stderr).toContain('Type DEV-SB to rewind it:');
    expect(stderr).toContain('give --yes');
    expect(stateOf(h.org)).toEqual(before);
    expect(h.org.updates).toEqual([]);
    expect(journalsOf(h, checkpoint)).toEqual([]);
  });

  it('refuses --yes without a checkpoint named, exit 2, before the org is reached', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    const connected = h.connected.length;

    for (const line of [
      ['rewind', '--org', 'DEV-SB', '--yes'],
      ['rewind', '--org', 'DEV-SB', '--checkpoint', 'latest', '--yes'],
      ['undo', '--org', 'DEV-SB', '--yes'],
    ]) {
      const { code, stdout, stderr } = await h.run(...line);
      expect(code, line.join(' ')).toBe(2);
      expect(stdout).toBe('');
      expect(stderr).toContain('--yes needs');
    }
    expect(h.connected.length).toBe(connected);
  });

  it('refuses, before its question, a rewind whose writes fire automation the org will not say, without --accept-automation: exit 1, nothing written', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    demo(h);
    const before = stateOf(h.org);

    const { code, stdout } = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--json',
    );

    expect(code).toBe(1);
    // The flows the org would not give are among what sends emails: the
    // preview said them not counted, and so does the refusal.
    const answered = JSON.parse(stdout) as { refusal: { code: string; message: string } };
    expect(answered.refusal.code).toBe('AUTOMATION');
    // The session of the org ended meanwhile, that is what refuses it.
    noteRefusedSession({ org: 'DEV-SB', alias: 'DEV-SB', renewal: sessionRenewedWords('DEV-SB') });
    onTestFinished(forgetRefusedSessions);
    const ended = await h.run('rewind', '--org', 'DEV-SB', '--json');
    expect(ended.code).toBe(1);
    expect(JSON.parse(ended.stdout)).toMatchObject({
      refusal: { code: 'SESSION_REFUSED' },
      wouldBeRefusedCodes: ['SESSION_REFUSED', 'AUTOMATION'],
    });
    expect(ended.stderr).toContain('DEV-SB stopped taking the session');
    expect(answered.refusal.message).toMatch(
      /^DEV-SB: what runs as the rewind writes could not all be read, so automation may run\. The emails it sends as the rewind writes were not counted against its daily limits, as what sends them was not read \(the org's flows: .*; the org's workflow rules: .*\)\. Rewind refused; give --accept-automation to rewind all the same\. No record was written\.$/,
    );
    expect(stateOf(h.org)).toEqual(before);
    expect(journalsOf(h, checkpoint)).toEqual([]);
  });

  it('refuses an undo whose writes fire automation the org will not say, without --accept-automation, naming the flag as the rewind does: exit 1, nothing written', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    demo(h);
    const rewound = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--json',
    );
    expect(rewound.code, rewound.stderr).toBe(0);
    clock += 60_000;
    const before = stateOf(h.org);

    const { code, stdout, stderr } = await h.run(
      'undo',
      '--org',
      'DEV-SB',
      '--checkpoint',
      checkpoint.checkpointId,
      '--yes',
      '--json',
    );

    expect(code).toBe(1);
    const answered = JSON.parse(stdout) as { refusal: { code: string; message: string } };
    expect(answered.refusal.code).toBe('AUTOMATION');
    expect(answered.refusal.message).toMatch(
      /^DEV-SB: what runs as the undo writes could not all be read, so automation may run\. .*Undo refused; give --accept-automation to undo the rewind all the same\. No record was written\.$/,
    );
    expect(stderr).toContain(
      'Undo refused; give --accept-automation to undo the rewind all the same.',
    );
    expect(stateOf(h.org)).toEqual(before);
  });

  it('names --accept-automation when the rewind itself reads automation its preview did not, a flow activated between the two: exit 1, nothing written (w50f)', async () => {
    const quiet: ForgeTargetAutomation = {
      objectsRead: ['Account', 'Case'],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 0,
      requests: 0,
    };
    const activated: ForgeTargetAutomation = {
      ...quiet,
      objects: [
        {
          objectApiName: 'Account',
          flows: [
            {
              apiName: 'Account_Touched',
              label: 'Account touched',
              timing: 'afterSave',
              startsOn: 'update',
              condition: 'read',
              permissions: [],
            },
          ],
          triggers: [],
        },
      ],
    };
    // The preview's read finds nothing; the rewind's own, before it writes,
    // finds the flow.
    let reads = 0;
    const h = harness({ automation: () => (++reads === 1 ? quiet : activated) });
    await taken(h, '--name', 'Before UAT');
    demo(h);
    const before = stateOf(h.org);

    const { code, stdout, stderr } = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--json',
    );

    expect(code).toBe(1);
    expect(reads).toBe(2);
    const answered = JSON.parse(stdout) as { refusal: { code: string; message: string } };
    expect(answered.refusal).toEqual({
      code: 'AUTOMATION',
      message:
        'DEV-SB: 1 flow(s), trigger(s) or rule(s) of Account run as the rewind brings records ' +
        'back, gives them their values back or deletes them. Rewind refused; give ' +
        '--accept-automation to rewind all the same. No record was written.',
    });
    expect(stderr).toContain('Rewind refused; give --accept-automation to rewind all the same.');
    expect(stderr).not.toContain('accept that it runs');
    expect(stateOf(h.org)).toEqual(before);
  });

  it('is refused once DataOps erased a person, in its dry run too, and goes with --accept-erased, which both take', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    clock += 30_000;
    await markDataChange(
      ORG_ID,
      { kind: 'erased', objects: ['Lead'] },
      { root: h.store.root, now: new Date(clock) },
    );
    demo(h);
    const before = stateOf(h.org);
    const line = ['--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--accept-automation'];

    const refused = await h.run('rewind', ...line, '--yes', '--json');
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({
      refusal: { code: 'REWIND_PREDATES_ERASURE' },
    });
    expect(stateOf(h.org)).toEqual(before);

    const dry = await h.run('rewind', ...line, '--accept-erased', '--dry-run', '--json');
    expect(dry.code, dry.stderr).toBe(0);
    expect(JSON.parse(dry.stdout)).not.toHaveProperty('refusal');
    expect(JSON.parse(dry.stdout)).not.toHaveProperty('wouldBeRefusedCodes');

    // The flag its refusal names was refused as if it had not been given.
    const accepted = await h.run('rewind', ...line, '--accept-erased', '--yes', '--json');
    expect(accepted.code, accepted.stderr).toBe(0);
    expect(JSON.parse(accepted.stdout)).toMatchObject({ status: 'success' });
    expect(h.org.all('Account').map((row) => row.Name)).not.toContain('Renamed');
  });

  it('is refused, and its preview says so, while the org may still run a call of a run that was killed, with when to ask again, and puts back afterwards what that call wrote', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    const before = stateOf(h.org);
    demo(h);
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    // A Sync killed as it sent its last call: nothing answers it.
    new CallsOut({ orgId: ORG_ID, runId: 'sync-1', by: 'sync' }).goes({
      doing: 'update',
      objectApiName: 'Account',
      rows: 1,
    });
    const line = ['--org', 'DEV-SB', '--checkpoint', 'Before UAT'];

    const refusal = {
      code: 'RUN_WRITING',
      message: expect.stringMatching(
        /^DEV-SB has not answered every call .*: a Sync, 1 Account record\(s\): .* No record (?:was|would be read or) written\.$/,
      ) as string,
      retryAt: expect.stringMatching(/Z$/) as string,
    };
    const shown = await h.run('preview', ...line, '--json');
    expect(JSON.parse(shown.stdout)).toMatchObject({ refusal });
    const early = await h.run('rewind', ...line, '--yes', '--accept-automation', '--json');
    // The org goes on with the call.
    h.org.edit('Account', id('001', 1), { Name: 'As the run wrote it' }, COLLEAGUE);
    expect(early.code).toBe(1);
    expect(JSON.parse(early.stdout)).toMatchObject({ refusal });

    clock += 11 * 60_000;
    vi.setSystemTime(Date.now() + 11 * 60_000);
    const { code, stderr } = await h.run('rewind', ...line, '--yes', '--accept-automation');
    expect(code, stderr).toBe(0);
    expect(stateOf(h.org).live).toEqual(before.live);
  });

  /** A job a killed Sync closed as it went, whose read back the org answers with `code`. */
  const jobLeft = (h: Harness, code: string): string => {
    const job = '750000000000001AAA';
    const run = new CallsOut({ orgId: ORG_ID, runId: 'sync-1', by: 'sync' });
    run.goes({ doing: 'update', objectApiName: 'Account', rows: 250 });
    run.opened('Account', job);
    h.org.jobRead = () => Promise.reject(Object.assign(new Error('no read'), { errorCode: code }));
    return job;
  };
  /** Both clocks go on, this machine's and the org's. */
  const minutesLater = (minutes: number): void => {
    clock += minutes * 60_000;
    vi.setSystemTime(Date.now() + minutes * 60_000);
  };

  it('waits for a job the org says it does not hold until it is priced to have ended, not for the days it keeps one', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    const before = stateOf(h.org);
    demo(h);
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    jobLeft(h, 'NOT_FOUND');
    const line = ['--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--yes', '--accept-automation'];

    const early = await h.run('rewind', ...line, '--json');
    expect(early.code).toBe(1);
    const { refusal } = JSON.parse(early.stdout) as { refusal: Record<string, unknown> };
    expect(refusal).toMatchObject({
      code: 'RUN_WRITING',
      retryAt: expect.stringMatching(/Z$/) as string,
    });
    // Nobody's word is asked for.
    expect(refusal).not.toHaveProperty('unreadJobs');
    expect(refusal.message).not.toContain('--accept-unread-job');

    minutesLater(30);
    const { code, stderr } = await h.run('rewind', ...line);
    expect(code, stderr).toBe(0);
    expect(stateOf(h.org).live).toEqual(before.live);
  });

  it('names the flag that says a job the org cannot be asked about has ended, and takes it, as its preview does', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    const before = stateOf(h.org);
    demo(h);
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    const job = jobLeft(h, 'INSUFFICIENT_ACCESS');
    const line = ['--org', 'DEV-SB', '--checkpoint', 'Before UAT'];
    const act = [...line, '--yes', '--accept-automation'];
    const named = {
      code: 'RUN_WRITING',
      message: expect.stringContaining(`--accept-unread-job ${job}`) as string,
      unreadJobs: [job],
    };

    minutesLater(24 * 60);
    const refused = await h.run('rewind', ...act, '--json');
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({ refusal: named });
    const shown = await h.run('preview', ...line, '--json');
    expect(JSON.parse(shown.stdout)).toMatchObject({ refusal: named });

    // The word of another job settles nothing of this one.
    const other = await h.run('rewind', ...act, '--accept-unread-job', '750000000000002AAA');
    expect(other.code).toBe(1);
    expect(other.stderr).toContain(`--accept-unread-job ${job}`);

    const accepted = await h.run('preview', ...line, '--accept-unread-job', job, '--json');
    expect(accepted.stdout).not.toContain('RUN_WRITING');
    // Kept: the rewind that follows waits for it no more.
    const { code, stderr } = await h.run('rewind', ...act);
    expect(code, stderr).toBe(0);
    expect(stateOf(h.org).live).toEqual(before.live);
  });

  it('says of a rewind that was killed, and of an undo, that a later one finished it, once it went through on every object', async () => {
    const h = harness();
    const { checkpointId } = await taken(h, '--name', 'Before UAT');
    demo(h);
    const line = ['--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--yes', '--accept-automation'];
    /** What a removal beside it says of `run`, its process gone. */
    const saidOf = (run: string) =>
      runsNotedIn(ORG_ID, { alive: () => false }).find(({ id: noted }) => noted === run)?.unended;
    const aim = { id: checkpointId };
    noteStorageBegun(ORG_ID, 'killed-rewind', 0, { action: 'checkpoint_rewind', aim });
    // One more to the same checkpoint, of one object: the rest is left as it is.
    const some = await h.run('rewind', ...line, '--object', 'Account', '--json');
    expect(some.code, some.stderr).toBe(0);
    expect(saidOf('killed-rewind')).not.toHaveProperty('finishedAt');

    const whole = await h.run('rewind', ...line, '--json');

    expect(whole.code, whole.stderr).toBe(0);
    expect(saidOf('killed-rewind')).toMatchObject({
      stopped: true,
      finishedAt: expect.stringMatching(/Z$/) as string,
    });

    const { rewindId } = JSON.parse(whole.stdout) as { rewindId: string };
    noteStorageBegun(ORG_ID, 'killed-undo', 0, {
      action: 'checkpoint_undo',
      aim: { id: rewindId },
    });
    const undone = await h.run('undo', ...line, '--json');
    expect(undone.code, undone.stderr).toBe(0);
    expect(saidOf('killed-undo')).toHaveProperty('finishedAt');
  });

  describe('on an org that delivers the emails of what still runs', () => {
    /** What an org on All email answers the read with. */
    const ALL_EMAIL = { compiled: true, success: true };

    it('refuses a rewind --accept-automation lets through, exit 1, nothing written, naming --accept-emails; rewinds with it', async () => {
      const h = harness();
      await taken(h, '--name', 'Before UAT');
      const atCheckpoint = stateOf(h.org);
      demo(h);
      h.org.anonymousApex = ALL_EMAIL;
      const before = stateOf(h.org);
      const line = ['rewind', '--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--yes'];

      const refused = await h.run(...line, '--accept-automation', '--json');

      expect(refused.code).toBe(1);
      const answered = JSON.parse(refused.stdout) as { refusal: { code: string; message: string } };
      expect(answered.refusal.code).toBe('EMAILS_DELIVERED');
      expect(answered.refusal.message).toContain(
        'DEV-SB delivers every email its automation sends (Setup > Deliverability: All email)',
      );
      expect(answered.refusal.message).toContain('Add --accept-emails to rewind all the same');
      expect(stateOf(h.org)).toEqual(before);

      const accepted = await h.run(...line, '--accept-automation', '--accept-emails', '--json');

      expect(accepted.code, accepted.stderr).toBe(0);
      expect(stateOf(h.org).live).toEqual(atCheckpoint.live);
    });

    it('says the deliverability in a preview, and in --dry-run the refusal a rewind would meet, exit 1', async () => {
      const h = harness();
      await taken(h, '--name', 'Before UAT');
      demo(h);
      h.org.anonymousApex = ALL_EMAIL;

      const { code, stdout, stderr } = await h.run(
        'rewind',
        '--org',
        'DEV-SB',
        '--checkpoint',
        'Before UAT',
        '--dry-run',
        '--accept-automation',
        '--json',
      );

      expect(code, stderr).toBe(1);
      expect(JSON.parse(stdout)).toMatchObject({
        deliverability: { reading: { level: 'all' }, senders: [] },
      });
      expect(stderr).toContain('deliverability: All email');
      expect(stderr).toContain(
        'a rewind now would be refused (EMAILS_DELIVERED): DEV-SB delivers every email',
      );
      // A script reads the code and the reason, as a dry run of Sync or a clone gives them.
      const answer = JSON.parse(stdout) as {
        refusal?: unknown;
        wouldBeRefused: string[];
        wouldBeRefusedCodes: string[];
      };
      expect(answer.wouldBeRefused).toEqual([
        expect.stringMatching(/^refused \(EMAILS_DELIVERED\): DEV-SB delivers every email/),
      ]);
      // Under the key every other dry run gives its codes in.
      expect(answer.wouldBeRefusedCodes).toEqual(['EMAILS_DELIVERED']);
      // Not the preview's own refusal, which `reset` stops on before its question.
      expect(answer).not.toHaveProperty('refusal');
    });

    it('says in --dry-run every refusal a rewind would meet, its automation and its emails, each with its code, the first the one a rewind without either flag is refused with', async () => {
      // A flow that emails an account's owner as it is updated, that nothing keeps quiet.
      const h = harness({
        automation: {
          objectsRead: ['Account'],
          objects: [
            {
              objectApiName: 'Account',
              flows: [
                {
                  apiName: 'Welcome',
                  label: 'Welcome',
                  timing: 'afterSave',
                  startsOn: 'update',
                  condition: 'read',
                  permissions: [],
                  messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
                },
              ],
              triggers: [],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
        },
      });
      await taken(h, '--name', 'Before UAT');
      demo(h);
      h.org.anonymousApex = ALL_EMAIL;
      const before = stateOf(h.org);
      const line = ['rewind', '--org', 'DEV-SB', '--checkpoint', 'Before UAT'];

      const dry = await h.run(...line, '--dry-run', '--json');

      expect(dry.code, dry.stderr).toBe(1);
      expect(dry.stderr).toContain('a rewind now would be refused (AUTOMATION): DEV-SB: 1 flow(s)');
      expect(dry.stderr).toContain(
        'a rewind now would be refused (EMAILS_DELIVERED): DEV-SB delivers every email',
      );
      const answer = JSON.parse(dry.stdout) as {
        wouldBeRefused: string[];
        wouldBeRefusedCodes: string[];
      };
      expect(answer.wouldBeRefusedCodes).toEqual(['AUTOMATION', 'EMAILS_DELIVERED']);
      expect(answer.wouldBeRefused).toEqual([
        expect.stringMatching(/^refused \(AUTOMATION\): DEV-SB: 1 flow\(s\)/),
        expect.stringMatching(/^refused \(EMAILS_DELIVERED\): DEV-SB delivers every email/),
      ]);
      // A rewind with the same flags is refused for the first, then, given its flag, the second.
      const first = await h.run(...line, '--yes', '--json');
      expect(JSON.parse(first.stdout)).toMatchObject({ refusal: { code: 'AUTOMATION' } });
      const second = await h.run(...line, '--yes', '--accept-automation', '--json');
      expect(JSON.parse(second.stdout)).toMatchObject({ refusal: { code: 'EMAILS_DELIVERED' } });
      expect(stateOf(h.org)).toEqual(before);
    });

    it('names every refusal a rewind given no flag is refused for, in its lines and under wouldBeRefused as its dry run names them, the first under refusal: lifting the first, a script is not refused next for the others (GT8)', async () => {
      // Live, through MCP, the rewind of a contact the recycle bin no longer
      // gave back answered RECREATE alone, and named acceptRecreate alone: a
      // client that gave it would have been refused AUTOMATION, then
      // EMAILS_DELIVERED, one at a time, where the preview named all three.
      const h = harness({
        automation: {
          objectsRead: ['Account', 'Case'],
          objects: [
            {
              objectApiName: 'Account',
              flows: [
                {
                  apiName: 'Welcome',
                  label: 'Welcome',
                  timing: 'afterSave',
                  startsOn: 'update',
                  condition: 'read',
                  permissions: [],
                  messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
                },
              ],
              triggers: [],
            },
          ],
          unread: [],
          conditionsNotRead: 0,
          conditionsBound: 0,
          requests: 0,
        },
      });
      await taken(h, '--name', 'Before UAT');
      demo(h);
      h.org.purge(id('500', 1));
      h.org.anonymousApex = ALL_EMAIL;
      const before = stateOf(h.org);
      const line = ['rewind', '--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--json'];

      const dry = await h.run(...line, '--dry-run');
      const refused = await h.run(...line, '--yes');

      expect(dry.code, dry.stderr).toBe(1);
      const { wouldBeRefused, wouldBeRefusedCodes } = JSON.parse(dry.stdout) as {
        wouldBeRefused: string[];
        wouldBeRefusedCodes: string[];
      };
      expect(wouldBeRefusedCodes).toEqual(['RECREATE', 'AUTOMATION', 'EMAILS_DELIVERED']);
      expect(refused.code).toBe(1);
      const answer = JSON.parse(refused.stdout) as {
        refusal: { code: string; message: string };
      };
      // The first under refusal, as before; every one beside it, as the dry run gives them.
      expect(answer).toEqual({
        refusal: { code: 'RECREATE', message: expect.stringContaining('--accept-recreate') },
        wouldBeRefused,
        wouldBeRefusedCodes,
      });
      expect(`refused (RECREATE): ${answer.refusal.message}`).toBe(wouldBeRefused[0]);
      // Its lines: the first's words, then each other on a line of its own,
      // naming the flag that lifts it.
      expect(refused.stderr).toContain(
        `${answer.refusal.message}\n${wouldBeRefused[1]}\n${wouldBeRefused[2]}\n`,
      );
      expect(wouldBeRefused[1]).toContain('--accept-automation');
      expect(wouldBeRefused[2]).toContain('--accept-emails');
      expect(stateOf(h.org)).toEqual(before);
    });

    it('asks nothing of an org that withholds them, and says so', async () => {
      const h = harness();
      await taken(h, '--name', 'Before UAT');
      demo(h);

      const { code, stdout, stderr } = await h.run(
        'rewind',
        '--org',
        'DEV-SB',
        '--checkpoint',
        'Before UAT',
        '--yes',
        '--accept-automation',
      );

      expect(code, stderr).toBe(0);
      expect(stdout).toContain('deliverability: System email only or No access');
    });

    it('refuses an undo --accept-automation lets through, exit 1, nothing written; undoes with --accept-emails', async () => {
      const h = harness();
      const checkpoint = await taken(h, '--name', 'Before UAT');
      demo(h);
      const rewound = await h.run(
        'rewind',
        '--org',
        'DEV-SB',
        '--checkpoint',
        'Before UAT',
        '--yes',
        '--accept-automation',
        '--json',
      );
      expect(rewound.code, rewound.stderr).toBe(0);
      clock += 60_000;
      h.org.anonymousApex = ALL_EMAIL;
      const before = stateOf(h.org);
      const line = ['undo', '--org', 'DEV-SB', '--checkpoint', checkpoint.checkpointId, '--yes'];

      const refused = await h.run(...line, '--accept-automation', '--json');

      expect(refused.code).toBe(1);
      expect(JSON.parse(refused.stdout)).toMatchObject({
        refusal: {
          code: 'EMAILS_DELIVERED',
          message: expect.stringContaining('Add --accept-emails to undo all the same') as unknown,
        },
      });
      expect(stateOf(h.org)).toEqual(before);

      const accepted = await h.run(...line, '--accept-automation', '--accept-emails', '--json');

      expect(accepted.code, accepted.stderr).toBe(0);
    });

    it('names every refusal an undo given no flag is refused for, its automation and its emails, the first under refusal and all of them under wouldBeRefused, each on its line', async () => {
      // Refused for its automation alone, an undo was refused next for its
      // emails once --accept-automation was given: told one at a time.
      const h = harness();
      const checkpoint = await taken(h, '--name', 'Before UAT');
      demo(h);
      const rewound = await h.run(
        'rewind',
        '--org',
        'DEV-SB',
        '--checkpoint',
        'Before UAT',
        '--yes',
        '--accept-automation',
        '--json',
      );
      expect(rewound.code, rewound.stderr).toBe(0);
      clock += 60_000;
      h.org.anonymousApex = ALL_EMAIL;
      const before = stateOf(h.org);
      const line = ['undo', '--org', 'DEV-SB', '--checkpoint', checkpoint.checkpointId, '--yes'];

      const refused = await h.run(...line, '--json');

      expect(refused.code).toBe(1);
      const answer = JSON.parse(refused.stdout) as {
        refusal: { code: string; message: string };
        wouldBeRefused: string[];
        wouldBeRefusedCodes: string[];
      };
      expect(answer.refusal.code).toBe('AUTOMATION');
      expect(answer.refusal.message).toContain('give --accept-automation to undo the rewind');
      expect(answer.wouldBeRefusedCodes).toEqual(['AUTOMATION', 'EMAILS_DELIVERED']);
      expect(answer.wouldBeRefused).toEqual([
        `refused (AUTOMATION): ${answer.refusal.message}`,
        expect.stringMatching(
          /^refused \(EMAILS_DELIVERED\): DEV-SB delivers every email[^]*Add --accept-emails to undo all the same/,
        ),
      ]);
      expect(refused.stderr).toContain(`${answer.refusal.message}\n${answer.wouldBeRefused[1]}\n`);
      expect(stateOf(h.org)).toEqual(before);
    });
  });

  it('refuses with --max-records, before it writes, a rewind of more records than it gives, exit 1, as a pipeline’s Rewind step is refused; rewinds one at the limit', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    const atCheckpoint = stateOf(h.org);
    demo(h);
    const before = stateOf(h.org);
    const rewind = (...flags: string[]) =>
      h.run(
        'rewind',
        '--org',
        'DEV-SB',
        '--checkpoint',
        'Before UAT',
        '--yes',
        '--accept-automation',
        '--json',
        ...flags,
      );

    const refused = await rewind('--max-records', '3');

    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout)).toEqual({
      refusal: {
        code: 'TOO_MANY_TO_REWIND',
        message:
          'The rewind of DEV-SB would rewind 4 records (1 to delete, 2 to give back, 1 to bring ' +
          'back), past --max-records 3. Rewind refused; read its preview (--dry-run), then give a ' +
          '--max-records that holds it. No record was written.',
      },
    });
    expect(stateOf(h.org)).toEqual(before);
    expect(h.org.updates).toEqual([]);
    expect(journalsOf(h, checkpoint)).toEqual([]);
    const dryRun = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--accept-automation',
      '--max-records',
      '3',
      '--dry-run',
    );
    expect(dryRun.code).toBe(1);
    expect(dryRun.stdout).toContain(
      '  a rewind now would be refused (TOO_MANY_TO_REWIND): The rewind of DEV-SB would rewind 4 records',
    );

    const atLimit = await rewind('--max-records', '4');
    expect(atLimit.code, atLimit.stderr).toBe(0);
    expect(stateOf(h.org).live).toEqual(atCheckpoint.live);
  });

  it('refuses with --refuse-when-active, before it writes, a rewind of an org someone else changed in the hour before, exit 1, saying how many people; its own user’s changes do not count', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    demo(h);
    const before = stateOf(h.org);
    const rewind = () =>
      h.run(
        'rewind',
        '--org',
        'DEV-SB',
        '--checkpoint',
        'Before UAT',
        '--yes',
        '--accept-automation',
        '--refuse-when-active',
        '--json',
      );

    const refused = await rewind();

    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout)).toEqual({
      refusal: {
        code: 'PEOPLE_ACTIVE',
        message:
          "1 person other than the user the rewind writes as changed records of the checkpoint's " +
          'objects in DEV-SB in the hour before the rewind read it: it would undo their work. ' +
          'Rewind refused; rewind once they are done, or without --refuse-when-active. No record ' +
          'was written.',
      },
    });
    expect(stateOf(h.org)).toEqual(before);
    expect(journalsOf(h, checkpoint)).toEqual([]);

    // An hour later, the colleague's changes are older than the hour; the
    // user the command connects as changed a record since, which is its own.
    clock += 60 * 60_000;
    h.org.edit('Case', id('500', 2), { Subject: 'Touched by the suite' }, MEMORY_ORG_USER);
    clock += 60_000;
    const rewound = await rewind();
    expect(rewound.code, rewound.stderr).toBe(0);
  });

  it('tells the preview whether the rewind may delete the records outside the checkpoint, as its flag says: what it counts of the emails is what this rewind writes', async () => {
    const asked: unknown[] = [];
    const h = harness({
      sending: (request) => {
        if (request.type === 'checkpoint:preview') asked.push(request.payload);
        return request;
      },
    });
    await taken(h, '--name', 'Before UAT');
    demo(h);

    await h.run('rewind', '--org', 'DEV-SB', '--dry-run', '--json');
    await h.run('rewind', '--org', 'DEV-SB', '--dry-run', '--accept-outside', '--json');

    expect(asked).toEqual([
      expect.objectContaining({ acceptOutside: false }),
      expect.objectContaining({ acceptOutside: true }),
    ]);
  });

  describe('a checkpoint of picked objects, records outside it made since under one it would delete', () => {
    /** What a delete of an account runs: a flow, which a rewind that deletes one is asked about. */
    const ON_ACCOUNT_DELETE: ForgeTargetAutomation = {
      objectsRead: ['Account'],
      objects: [
        {
          objectApiName: 'Account',
          flows: [
            {
              apiName: 'Account_Gone',
              label: 'Account gone',
              timing: 'beforeSave',
              startsOn: 'delete',
              condition: 'read',
              permissions: [],
            },
          ],
          triggers: [],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 0,
      requests: 0,
    };

    /** A checkpoint of accounts alone, then an account made since with a case under it, outside it. */
    async function caseUnderNewAccount(
      sending?: (request: PanelRequest) => PanelRequest,
    ): Promise<Harness> {
      const org = new CliTestOrg({
        children: { Account: [{ childSObject: 'Case', field: 'AccountId', cascadeDelete: true }] },
      });
      org.changeSchema('Case', [
        ...STAMP_FIELDS,
        writable('Subject'),
        { ...writable('AccountId'), type: 'reference', referenceTo: ['Account'] },
      ]);
      const h = harness({ org, automation: ON_ACCOUNT_DELETE, ...(sending ? { sending } : {}) });
      await taken(h, '--name', 'Accounts', '--object', 'Account');
      clock = T0 + 60_000;
      h.org.add('Account', { Id: id('001', 3), Name: 'Made since', LastModifiedById: COLLEAGUE });
      h.org.add('Case', {
        Id: id('500', 3),
        Subject: 'Under it',
        AccountId: id('001', 3),
        LastModifiedById: COLLEAGUE,
      });
      clock = T0 + 120_000;
      return h;
    }

    it('counts, without --accept-outside, what the rewind writes, and is refused for nothing it does not write: it keeps the account the case hangs from (GC2)', async () => {
      const h = await caseUnderNewAccount();
      const before = stateOf(h.org);

      const kept = await h.run('rewind', '--org', 'DEV-SB', '--dry-run', '--json');

      // The account stays, and the rewind ends partial for it: so does its dry run.
      expect(kept.code, kept.stderr).toBe(3);
      const answer = JSON.parse(kept.stdout) as Record<string, unknown>;
      expect(answer).toMatchObject({ toDelete: 0, differs: true, wouldEnd: 'partial' });
      expect(kept.stderr.trimEnd().split('\n').at(-1)).toBe(
        'The rewind would end partial, exit 3, as the org would still differ: Account 1 kept for ' +
          'records outside that hang from them.',
      );
      expect(answer).not.toHaveProperty('wouldBeRefusedCodes');
      expect(answer).not.toHaveProperty('objects');
      expect(answer.kept).toEqual([
        { objectApiName: 'Account', reason: 'outsideNotAccepted', count: 1 },
      ]);
      expect(kept.stderr).toContain('  0 to delete · 0 to give back · 0 to bring back');
      expect(kept.stderr).toContain(
        '  kept: 1 Account record(s) — records outside the checkpoint made since hang from them, which deleting them would delete too: kept, unless --accept-outside',
      );
      expect(kept.stderr).not.toContain('nothing to rewind');
      expect(kept.stderr).not.toContain('a rewind now would be refused');
      // What runs as it writes, of what it writes: nothing of the account it keeps.
      expect(kept.stderr).not.toContain("'Account gone'");
      expect(kept.stderr).not.toContain('runs as a rewind writes');

      // Told it may, it deletes the account and its case, and its flow is asked for.
      const deletes = await h.run(
        'rewind',
        '--org',
        'DEV-SB',
        '--dry-run',
        '--accept-outside',
        '--json',
      );
      expect(JSON.parse(deletes.stdout)).toMatchObject({
        toDelete: 1,
        wouldBeRefusedCodes: ['AUTOMATION'],
      });
      expect(deletes.stderr).toContain(
        "  what DEV-SB runs as a rewind writes (updates, deletes, records brought back):\n    Account: 1 flow(s) or rule(s): 'Account gone'",
      );
      expect(stateOf(h.org)).toEqual(before);

      const line = ['rewind', '--org', 'DEV-SB', '--checkpoint', 'Accounts'];
      const rewound = await h.run(...line, '--yes', '--json');
      expect(rewound.code, rewound.stderr).toBe(3);
      expect(stateOf(h.org)).toEqual(before);
    });

    it('previews, with preview, the rewind its line runs, without --accept-outside: the emails and the numbers of what it writes, the org differing all the same', async () => {
      const asked: unknown[] = [];
      const h = await caseUnderNewAccount((request) => {
        if (request.type === 'checkpoint:preview') asked.push(request.payload);
        return request;
      });

      const previewed = await h.run('preview', '--org', 'DEV-SB', '--json');
      const failing = await h.run('preview', '--org', 'DEV-SB', '--fail-on-change', '--json');

      expect(asked).toEqual([
        expect.objectContaining({ acceptOutside: false }),
        expect.objectContaining({ acceptOutside: false }),
      ]);
      expect(previewed.code, previewed.stderr).toBe(0);
      expect(JSON.parse(previewed.stdout)).toMatchObject({
        toDelete: 0,
        differs: true,
        kept: [{ objectApiName: 'Account', reason: 'outsideNotAccepted', count: 1 }],
      });
      expect(previewed.stderr).toContain(
        '  kept: 1 Account record(s) — records outside the checkpoint',
      );
      expect(failing.code).toBe(3);
    });
  });

  it('previews with --dry-run and stops: exit 1 as the rewind it says refused, nothing written, the preview’s JSON', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    demo(h);
    const before = stateOf(h.org);

    const { code, stdout, stderr } = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--dry-run',
      '--json',
    );

    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({
      toDelete: 1,
      toGiveBack: 2,
      toBringBack: 1,
      differs: true,
    });
    // What a rewind now would meet, said beside the preview.
    expect(stderr).toContain(
      'a rewind now would be refused (AUTOMATION): DEV-SB: what runs as the rewind writes',
    );
    expect(stateOf(h.org)).toEqual(before);
    expect(JSON.parse(stdout)).not.toHaveProperty('mutePlan');

    // Asked to mute, the preview's JSON says what a rewind's mute would do, and its plan.
    const muted = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--dry-run',
      '--json',
      '--mute-automation',
    );
    // What the mute leaves running is still not accepted: refused all the same.
    expect(muted.code).toBe(1);
    const answer = JSON.parse(muted.stdout) as {
      mutedAutomation?: { state: string; assigned: string[] };
      mutePlan?: { assign: unknown[]; silenced: unknown[]; stillRuns: unknown[] };
      wouldBeRefusedCodes?: string[];
    };
    expect(answer.wouldBeRefusedCodes).toEqual(['AUTOMATION']);
    expect(answer.mutedAutomation).toMatchObject({ assigned: [] });
    expect(answer.mutePlan).toMatchObject({
      assign: expect.any(Array),
      stillRuns: expect.any(Array),
    });
    expect(stateOf(h.org)).toEqual(before);
  });

  it('ends the dry run on what it does not know where an object could not be read, never on a rewind that would change nothing', async () => {
    const h = harness();
    await taken(h, '--name', 'Before');
    h.org.refuseRead.set('Case', { errorCode: 'QUERY_TIMEOUT', message: 'too long' });

    const dry = await h.run('rewind', '--org', 'DEV-SB', '--dry-run', '--json');

    expect(dry.code, dry.stderr).toBe(3);
    expect(JSON.parse(dry.stdout)).toMatchObject({ differs: true });
    expect(dry.stderr).toContain('could not be read: Case — ');
    expect(dry.stderr).not.toContain('would change nothing');
    expect(dry.stderr.trimEnd().split('\n').slice(-2)).toEqual([
      "What a rewind to 'Before' would do is not known: Case could not be read, as said above. " +
        'Nothing else would change. Run the dry run again once it can be read.',
      'The rewind would end partial, exit 3, as the org would still differ: Case could not be read.',
    ]);
    // As the rewind ends, which reads it no better.
    const line = ['rewind', '--org', 'DEV-SB', '--checkpoint', 'Before'];
    expect((await h.run(...line, '--yes', '--json')).code).toBe(3);
  });

  describe('--dry-run --mute-automation', () => {
    /** A flow a bypass keeps quiet, that emails the owner, and one nothing keeps quiet, that sends nothing. */
    const AUTOMATION: ForgeTargetAutomation = {
      objectsRead: ['Account'],
      objects: [
        {
          objectApiName: 'Account',
          flows: [
            {
              apiName: 'Welcome',
              label: 'Welcome',
              timing: 'afterSave',
              startsOn: 'update',
              condition: 'read',
              permissions: [{ name: 'Skip_Flows', bypass: true, held: false }],
              messages: [{ kind: 'email', name: 'Tell owner', limit: 'SingleEmail' }],
            },
            {
              apiName: 'Follow_up',
              label: 'Follow up',
              timing: 'afterSave',
              startsOn: 'update',
              condition: 'read',
              permissions: [],
            },
          ],
          triggers: [],
        },
      ],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 0,
      requests: 0,
      bypassGrants: [
        {
          permission: 'Skip_Flows',
          permissionSets: [{ name: 'Skip_Flows_Set', label: 'Skip', grants: 1 }],
        },
      ],
    };
    const LINE = ['rewind', '--org', 'DEV-SB', '--dry-run', '--accept-automation'] as const;

    it('says of its emails what its mute says: the sender silenced is not announced, in the lines as in the JSON, and the org is not asked whether it delivers them', async () => {
      const h = harness({ automation: AUTOMATION });
      await taken(h, '--name', 'Before UAT');
      demo(h);
      h.org.anonymousApex = { compiled: true, success: true };

      const unmuted = await h.run(...LINE, '--json');
      expect(unmuted.stderr).toContain("flow(s) or rule(s): 'Welcome', 'Follow up'");
      expect(unmuted.stderr).toContain('(Welcome)');
      expect(unmuted.stderr).toContain('deliverability: All email');
      expect(JSON.parse(unmuted.stdout)).toMatchObject({
        emails: [{ limit: 'SingleEmail' }],
        deliverability: { reading: { level: 'all' } },
      });
      h.org.anonymousAsked.length = 0;

      const muted = await h.run(...LINE, '--json', '--mute-automation');

      expect(muted.code, muted.stderr).toBe(1);
      expect(muted.stderr).toContain('mute: planned, the permission set(s) holding Skip_Flows');
      expect(muted.stderr).toContain('silenced: Account: flow "Welcome" (bypass Skip_Flows)');
      expect(muted.stderr).toContain('still runs: Account: flow "Follow up" (no bypass');
      // The lines of what runs and of the emails name no flow the mute keeps quiet.
      expect(muted.stderr).toContain("1 flow(s) or rule(s): 'Follow up'");
      expect(muted.stderr).not.toContain("'Welcome'");
      expect(muted.stderr).not.toContain('emails:');
      expect(muted.stderr).not.toContain('deliverability:');
      const answer = JSON.parse(muted.stdout) as Record<string, unknown>;
      expect(answer).not.toHaveProperty('emails');
      expect(answer).not.toHaveProperty('deliverability');
      expect(answer).toMatchObject({ mutedAutomation: { state: 'planned' } });
      expect(h.org.anonymousAsked).toEqual([]);
    });

    it('says under wouldBeRefused the mute a rewind is refused for, by a user who cannot assign permission sets, assigning nothing; the rewind is refused so', async () => {
      const h = harness({ automation: AUTOMATION });
      await taken(h, '--name', 'Before UAT');
      demo(h);
      const before = stateOf(h.org);

      // The suite's user: View All Data and Modify All Data, neither Assign
      // Permission Sets nor Manage Users.
      const dry = await h.run(...LINE, '--json', '--mute-automation');

      expect(dry.code, dry.stderr).toBe(1);
      const answer = JSON.parse(dry.stdout) as { wouldBeRefused?: string[] };
      expect(answer.wouldBeRefused).toEqual([
        expect.stringMatching(
          /^refused \(MUTE\): The target's automation cannot be muted: the user the run writes as cannot assign permission sets/,
        ),
      ]);
      expect(stateOf(h.org)).toEqual(before);

      const real = await h.run(
        'rewind',
        '--org',
        'DEV-SB',
        '--checkpoint',
        'Before UAT',
        '--yes',
        '--accept-automation',
        '--mute-automation',
        '--json',
      );
      expect(real.code).toBe(1);
      expect(JSON.parse(real.stdout)).toMatchObject({ refusal: { code: 'MUTE' } });
      expect(stateOf(h.org)).toEqual(before);
    });

    it('says no mute refusal for a user who may assign permission sets', async () => {
      const h = harness({ automation: AUTOMATION });
      await taken(h, '--name', 'Before UAT');
      demo(h);
      Object.assign(h.org.all('UserPermissionAccess')[0] ?? {}, {
        PermissionsAssignPermissionSets: true,
      });

      const dry = await h.run(...LINE, '--json', '--mute-automation');

      expect(dry.code, dry.stderr).toBe(0);
      const answer = JSON.parse(dry.stdout) as Record<string, unknown>;
      expect(answer).not.toHaveProperty('wouldBeRefused');
      expect(answer).toMatchObject({ mutedAutomation: { state: 'planned' } });
    });

    it('keeps saying the emails of what the mute leaves running', async () => {
      const [object] = AUTOMATION.objects;
      if (!object) throw new Error('no object');
      const noBypass = object.flows.map((flow) => ({ ...flow, permissions: [] }));
      const h = harness({
        automation: { ...AUTOMATION, objects: [{ ...object, flows: noBypass }] },
      });
      await taken(h, '--name', 'Before UAT');
      demo(h);
      h.org.anonymousApex = { compiled: true, success: true };

      const { stderr, stdout } = await h.run(...LINE, '--json', '--mute-automation');

      expect(stderr).toContain('(Welcome)');
      expect(stderr).toContain('deliverability: All email');
      expect(JSON.parse(stdout)).toMatchObject({ emails: [{ limit: 'SingleEmail' }] });
    });
  });

  it('stops comparing a field with --ignore-field from now on, kept in the checkpoint: a difference only there leaves nothing to rewind', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    clock = T0 + 60_000;
    h.org.edit('Case', id('500', 1), { Subject: 'Touched by a flow' }, COLLEAGUE);
    clock = T0 + 120_000;

    const { code, stdout } = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--ignore-field',
      'Case.Subject',
      '--dry-run',
    );

    expect(code).toBe(0);
    expect(stdout).toContain(
      "not compared from now on, nor written back: Case.Subject (kept in 'Before UAT')",
    );
    expect(stdout).toContain('nothing to rewind');
    expect((await h.store.read(checkpoint.checkpointId))?.checkpoint?.ignoredFields).toEqual([
      'Case.Subject',
    ]);
  });

  it('exits 3 when records still differ once it read the org again, each said with why', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    demo(h);
    h.org.refuseUpdate.set(id('001', 2), {
      statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
      message: 'Name must say who owns it',
    });

    const { code, stdout, stderr } = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--json',
    );

    expect(code).toBe(3);
    const answer = JSON.parse(stdout) as RewindJson;
    expect(answer.status).toBe('partial');
    expect(answer.residual).toContainEqual(
      expect.objectContaining({ object: 'Account', reason: 'refused', count: 1 }),
    );
    expect(stderr).toContain(
      "DEV-SB is back at 'Before UAT' but for 1 record(s) that still differ",
    );
    expect(stderr).toMatch(
      / {2}Account 1 \[001000000000002AAA\] — refused: .*Name must say who owns it/,
    );
    // It wrote the rest: its undo is offered.
    expect(answer.undo?.until).toEqual(expect.any(String));
    expect(stderr).toContain('  undo it until ');
  });

  it('offers no undo of a rewind that wrote nothing, the org refusing its every write: exit 1, neither its lines nor its JSON', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    demo(h);
    // The case created since, the two accounts changed since, and the case
    // deleted since, emptied from the bin: Salesforce still lists it deleted.
    h.org.refuse.set(id('500', 2), 'Held by a rule of the org');
    for (const account of [id('001', 1), id('001', 2)]) {
      h.org.refuseUpdate.set(account, {
        statusCode: 'FIELD_CUSTOM_VALIDATION_EXCEPTION',
        message: 'Name must say who owns it',
      });
    }
    h.org.empty(id('500', 1));
    const before = stateOf(h.org);

    const { code, stdout, stderr } = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--json',
    );

    expect(code).toBe(1);
    const answer = JSON.parse(stdout) as RewindJson;
    expect(answer).toMatchObject({
      status: 'failure',
      deleted: { done: 0 },
      givenBack: { done: 0 },
      broughtBack: { done: 0 },
    });
    expect(answer).not.toHaveProperty('undo');
    expect(stderr).toContain("Nothing of the rewind of DEV-SB to 'Before UAT' went through");
    expect(stderr).not.toContain('undo it until');
    expect(stderr).not.toContain('undo --org');
    expect(stateOf(h.org)).toEqual(before);
  });

  it('exits 4 when someone else changed a record during the rewind, left as they made it', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    demo(h);
    h.org.afterUpdate = (objectApiName) => {
      if (objectApiName !== 'Account') return;
      h.org.afterUpdate = undefined;
      h.org.edit('Account', id('001', 1), { Name: 'Changed during the rewind' }, COLLEAGUE);
    };

    const { code, stdout, stderr } = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--json',
    );

    expect(code).toBe(4);
    const answer = JSON.parse(stdout) as RewindJson;
    expect(answer).toMatchObject({ status: 'unstable', verify: { stable: false } });
    expect(answer.residual).toContainEqual(
      expect.objectContaining({ object: 'Account', reason: 'changedDuringRewind', by: COLLEAGUE }),
    );
    expect(stderr).toContain('Someone kept writing to DEV-SB during the rewind');
    expect(h.org.all('Account').find((row) => row.Id === id('001', 1))?.Name).toBe(
      'Changed during the rewind',
    );
  });

  it('exits 4 when someone changes a record right before the rewind deletes it, and 3 when they do before the undo deletes one: it stays', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    demo(h);
    h.org.add('Account', { Id: id('001', 9), Name: 'New', LastModifiedById: COLLEAGUE });
    h.org.trash('Account', id('001', 2), COLLEAGUE);
    /** Someone changes the case as the first delete, of an account, goes: before its own. */
    const changedMeanwhile = (Id: string): void => {
      h.org.beforeDelete = () => {
        h.org.beforeDelete = undefined;
        h.org.edit('Case', Id, { Subject: 'Theirs' }, COLLEAGUE);
      };
    };
    const line = ['--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--yes', '--accept-automation'];

    changedMeanwhile(id('500', 2));
    const rewound = await h.run('rewind', ...line, '--json');

    expect(rewound.code).toBe(4);
    expect((JSON.parse(rewound.stdout) as RewindJson).residual).toContainEqual(
      expect.objectContaining({ object: 'Case', reason: 'changedDuringRewind', by: COLLEAGUE }),
    );

    changedMeanwhile(id('500', 1));
    const undone = await h.run('undo', ...line, '--json');

    expect(undone.code).toBe(3);
    expect(h.org.all('Case').map(({ Id, Subject }) => [Id, Subject])).toEqual([
      [id('500', 2), 'Theirs'],
      [id('500', 1), 'Theirs'],
    ]);
  });

  it('exits 3 when its own user changed records while it waited for the alias, one it was to give back and one it had not named: both left, and said', async () => {
    // As the alias is typed: between the preview it read and the rewind it asks.
    const h = harness({
      sending: (request) => {
        if (request.type === 'checkpoint:rewind') {
          clock += 5_000;
          h.org.edit('Account', id('001', 1), { Name: 'Worked on meanwhile' }, MEMORY_ORG_USER);
          h.org.add('Account', {
            Id: id('001', 77),
            Name: 'Made meanwhile',
            LastModifiedById: MEMORY_ORG_USER,
          });
        }
        return request;
      },
    });
    await taken(h, '--name', 'Before UAT');
    demo(h);

    const { code, stdout, stderr } = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--json',
    );

    expect(code, stderr).toBe(3);
    const answer = JSON.parse(stdout) as RewindJson;
    expect(answer).toMatchObject({ status: 'partial', verify: { stable: true } });
    expect(answer.residual).toEqual([
      expect.objectContaining({ object: 'Account', reason: 'changedSincePreview', count: 2 }),
    ]);
    expect(stderr).toMatch(/Account 2 — changed since the preview: rewind again to include them/);
    const names = new Map(h.org.all('Account').map((row) => [row.Id, row.Name]));
    expect(names.get(id('001', 1))).toBe('Worked on meanwhile');
    expect(names.get(id('001', 77))).toBe('Made meanwhile');
  });

  it('exits 1, having written nothing, when a masking of its own user reached every record it was to give back while it waited for the alias', async () => {
    const accounts = [1, 2].map((n) => id('001', n));
    const h = harness({
      sending: (request) => {
        if (request.type === 'checkpoint:rewind') {
          clock += 5_000;
          for (const each of accounts) {
            h.org.edit('Account', each, { Name: 'Masked meanwhile' }, MEMORY_ORG_USER);
          }
        }
        return request;
      },
    });
    await taken(h, '--name', 'Before UAT');
    clock = T0 + 60_000;
    for (const each of accounts) h.org.edit('Account', each, { Name: 'Renamed' }, COLLEAGUE);
    clock = T0 + 120_000;
    h.org.ticking = true;

    const { code, stdout, stderr } = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--json',
    );

    expect(code, stderr).toBe(1);
    const answer = JSON.parse(stdout) as RewindJson;
    expect(answer).toMatchObject({ status: 'failure', givenBack: { done: 0 } });
    expect(answer.residual).toEqual([
      expect.objectContaining({ object: 'Account', reason: 'changedSincePreview', count: 2 }),
    ]);
    const names = h.org
      .all('Account')
      .flatMap(({ Id, Name }) => (accounts.includes(String(Id)) ? [Name] : []));
    expect(names).toEqual(['Masked meanwhile', 'Masked meanwhile']);
  });

  it('stops at Ctrl-C before its next call to the org, exit 130, leaving its journal; rewind again takes it up and finishes', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    const atCheckpoint = stateOf(h.org);
    demo(h);
    h.org.beforeDelete = () => {
      h.org.beforeDelete = undefined;
      process.emit('SIGINT');
    };

    const stopped = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--json',
    );

    expect(stopped.code).toBe(130);
    expect(stopped.stderr).toContain(
      'interrupted: the rewind stops before its next call to the org',
    );
    const first = JSON.parse(stopped.stdout) as RewindJson;
    expect(first.status).toBe('cancelled');
    expect(stopped.stderr).toContain("Stopped part way: DEV-SB is between 'Before UAT' and now.");
    expect(journalsOf(h, checkpoint)).toEqual([first.rewindId]);
    expect((await h.store.read(checkpoint.checkpointId))?.checkpoint?.lastRewind).toMatchObject({
      rewindId: first.rewindId,
    });
    expect(
      (await h.store.read(checkpoint.checkpointId))?.checkpoint?.lastRewind?.endedAt,
    ).toBeUndefined();

    const again = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--json',
    );

    expect(again.code, again.stderr).toBe(0);
    expect(JSON.parse(again.stdout)).toMatchObject({ status: 'success', rewindId: first.rewindId });
    expect(stateOf(h.org).live).toEqual(atCheckpoint.live);
  });

  it('takes up a rewind stopped part way without the flags it began with, saying what it does not ask again: exit 0; the next rewind of the checkpoint asks for them', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    const atCheckpoint = stateOf(h.org);
    demo(h);
    h.org.beforeDelete = () => {
      h.org.beforeDelete = undefined;
      process.emit('SIGINT');
    };
    const line = ['rewind', '--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--yes', '--json'];

    const stopped = await h.run(...line, '--accept-automation');
    expect(stopped.code).toBe(130);
    // Something is left for the org's automation to run on.
    h.org.edit('Account', id('001', 1), { Name: 'Renamed again' }, COLLEAGUE);

    const dry = await h.run(...line.filter((flag) => flag !== '--yes'), '--dry-run');
    expect(dry.code, dry.stderr).toBe(0);
    expect(JSON.parse(dry.stdout)).not.toHaveProperty('wouldBeRefusedCodes');

    const again = await h.run(...line);
    expect(again.code, again.stderr).toBe(0);
    expect(again.stderr).toContain(
      'does not ask again what was accepted when that one began: the automation that runs as it ' +
        'writes (--accept-automation)',
    );
    expect(stateOf(h.org).live).toEqual(atCheckpoint.live);

    h.org.edit('Account', id('001', 1), { Name: 'Renamed once more' }, COLLEAGUE);
    const next = await h.run(...line);
    expect(next.code).toBe(1);
    expect(JSON.parse(next.stdout)).toMatchObject({ refusal: { code: 'AUTOMATION' } });
  });

  it('says a rewind stopped before it wrote anything in the words of one stopped before its first write, exit 130', async () => {
    // Stopped as it read the org again, it said "The rewind was stopped
    // before it wrote anything to the org.", and stopped before its
    // operation was listed "Stopped before it wrote anything: … is as it was
    // before this rewind": two sentences for one stop.
    const h = harness({
      sending: (request) => {
        if (request.type === 'checkpoint:rewind') process.emit('SIGINT');
        return request;
      },
    });
    await taken(h, '--name', 'Before UAT');
    demo(h);
    const before = stateOf(h.org);

    const stopped = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--json',
    );

    const said =
      "Stopped before it wrote anything: DEV-SB is as it was before this rewind. Rewind again to rewind it to 'Before UAT'.";
    expect(stopped.code).toBe(130);
    expect(JSON.parse(stopped.stdout)).toEqual({ refusal: { code: 'CANCELLED', message: said } });
    expect(stopped.stderr).toContain(said);
    expect(stopped.stderr).not.toContain('The rewind was stopped before it wrote anything');
    expect(stateOf(h.org)).toEqual(before);
  });

  it('refuses a production org with the guard’s words, exit 1, writing nothing', async () => {
    const options: { production?: boolean } = {};
    const h = harness(options);
    await taken(h, '--name', 'Before UAT');
    demo(h);
    h.org.edit('Organization', ORG_ID, { OrganizationType: 'Enterprise Edition' });
    options.production = true;
    const before = stateOf(h.org);

    const { code, stdout } = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--json',
    );

    expect(code).toBe(1);
    expect((JSON.parse(stdout) as { refusal: { code: string } }).refusal.code).toBe('PRODUCTION');
    expect(stateOf(h.org)).toEqual(before);
    expect(h.org.updates).toEqual([]);
  });
});

describe('sandforge-checkpoint, a rewind of some objects', () => {
  it('previews a rewind of the objects named: their numbers, the plan of what it does and leaves, exit 3 with --fail-on-change only when they differ', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    demo(h);

    const cases = await h.run(
      'preview',
      '--org',
      'DEV-SB',
      '--object',
      'case',
      '--fail-on-change',
      '--json',
    );

    expect(cases.code).toBe(3);
    const answer = JSON.parse(cases.stdout) as Record<string, unknown>;
    expect(answer).toMatchObject({
      objects: ['Case'],
      toDelete: 1,
      toGiveBack: 0,
      toBringBack: 1,
      differs: true,
      selection: {
        objects: ['Case'],
        acts: [{ objectApiName: 'Case', picked: true, toDelete: 1, toBringBack: 1 }],
        left: [],
        needs: [],
      },
    });
    // The diff whole: the accounts renamed are in it, not in the numbers.
    const diff = answer.diff as { objects: Array<{ objectApiName: string }> };
    expect(diff.objects.map((o) => o.objectApiName).sort()).toEqual(['Account', 'Case']);
    expect(cases.stderr).toContain('  1 to delete · 0 to give back · 1 to bring back');
    expect(cases.stderr).toContain('  limited to Case: the other objects are left as they are');
  });

  it('refuses an --object the checkpoint does not hold, exit 2 and nothing on stdout, before the org is reached', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    const connected = h.connected.length;

    const preview = await h.run('preview', '--org', 'DEV-SB', '--object', 'Lead', '--json');
    const rewind = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--object',
      'Lead',
      '--yes',
    );
    const line = await h.run('preview', '--org', 'DEV-SB', '--object', 'Lead;Case');

    expect(preview).toMatchObject({ code: 2, stdout: '' });
    expect(preview.stderr).toContain("--object: 'Before UAT' holds no Lead.");
    expect(rewind.code).toBe(2);
    expect(line.code).toBe(2);
    expect(line.stderr).toContain('--object takes an object\'s API name, not "Lead;Case".');
    expect(h.connected).toHaveLength(connected);
  });

  it('rewinds the objects named alone: exit 0 once they match, the JSON naming what still differs in the others, the ledger the objects it was limited to', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    const atCheckpoint = stateOf(h.org) as { live: { Account: unknown[]; Case: unknown[] } };
    demo(h);

    const { code, stdout, stderr } = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--object',
      'Case',
      '--yes',
      '--accept-automation',
      '--json',
    );

    expect(code, stderr).toBe(0);
    const now = stateOf(h.org) as { live: { Account: unknown[]; Case: unknown[] } };
    expect(now.live.Case).toEqual(atCheckpoint.live.Case);
    expect(now.live.Account).not.toEqual(atCheckpoint.live.Account);
    const answer = JSON.parse(stdout) as RewindJson & Record<string, unknown>;
    expect(answer).toMatchObject({
      status: 'success',
      limitedTo: ['Case'],
      notRewound: { objects: ['Account'], records: 2 },
      deleted: { done: 1 },
      broughtBack: { done: 1 },
      residual: [],
    });
    expect(stderr).toContain("Case of DEV-SB is back at 'Before UAT': read again, nothing differs");
    expect(stderr).toContain('  not rewound: 2 record(s) of Account still differ');
    const ledger = h.store.folderOf(ORG_ID, checkpoint.checkpointId).dir;
    const lines = readFileSync(join(ledger, '..', 'rewinds.ndjson'), 'utf8')
      .trim()
      .split('\n');
    expect(JSON.parse(lines[lines.length - 1] ?? '{}')).toMatchObject({
      kind: 'rewind',
      objects: ['Account', 'Case'],
      limitedTo: ['Case'],
    });
  });

  it('counts the relations that go with the contacts a rewind of contacts alone deletes, in its dry run, its lines and its JSON, and in those of its undo', async () => {
    // Run for real on a run's checkpoint, the rewind of its 1,000 contacts
    // said "deleted 1,001" and its undo "brought back 1,001", their 1,000
    // relations gone and back with them.
    const quiet: ForgeTargetAutomation = {
      objectsRead: ['Account', 'Contact', 'AccountContactRelation'],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 0,
      requests: 0,
    };
    const org = new RelationsOrg();
    // Salesforce undeletes a relation only with its contact or its account.
    org.comesBackOnlyWithParent.add('AccountContactRelation');
    const h = harness({ org, automation: quiet });
    await taken(h, '--name', 'Before the run', '--object', 'Account', '--object', 'Contact');
    clock = T0 + 60_000;
    h.org.add('Account', {
      Id: id('001', 3),
      Name: 'Made by the run',
      LastModifiedById: COLLEAGUE,
    });
    for (const n of [1, 2]) {
      h.org.add('Contact', {
        Id: id('003', n),
        LastName: 'Made by the run',
        AccountId: id('001', 3),
        LastModifiedById: COLLEAGUE,
      });
      h.org.add('AccountContactRelation', {
        Id: id('07k', n),
        AccountId: id('001', 3),
        ContactId: id('003', n),
        LastModifiedById: COLLEAGUE,
      });
    }
    clock = T0 + 120_000;
    const limited = ['--object', 'Contact', '--accept-outside'];

    const dry = await h.run('rewind', '--org', 'DEV-SB', ...limited, '--dry-run');
    expect(dry.code, dry.stderr).toBe(0);
    expect(dry.stdout).toContain('  4 to delete · 0 to give back · 0 to bring back');
    expect(dry.stdout).toContain(
      '  also deleted with them, outside the objects named: AccountContactRelation 2 — made since',
    );

    const rewound = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before the run',
      ...limited,
      '--yes',
      '--json',
    );
    expect(rewound.code, rewound.stderr).toBe(0);
    expect(h.org.all('Contact')).toEqual([]);
    expect(h.org.all('AccountContactRelation')).toEqual([]);
    const answer = JSON.parse(rewound.stdout) as RewindJson & Record<string, unknown>;
    expect(answer).toMatchObject({ status: 'success', deleted: { planned: 4, done: 4 } });
    expect(answer.objects).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ object: 'AccountContactRelation', deleted: 2 }),
        expect.objectContaining({ object: 'Contact', deleted: 2 }),
      ]),
    );
    expect(rewound.stderr).toContain(
      'deleted 4 record(s) added since the checkpoint — created, or brought back from the ' +
        'recycle bin they were in when it was taken —, 2 of them with the record they hang from',
    );
    clock += 60_000;

    const undo = await h.run(
      'undo',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before the run',
      '--yes',
      '--json',
    );
    expect(undo.code, undo.stderr).toBe(0);
    expect(h.org.all('AccountContactRelation').map((row) => row.Id)).toHaveLength(2);
    expect(undo.stderr).toContain(
      'it brings back 2 record(s) the rewind deleted, with the 2 deleted with them',
    );
    expect(undo.stderr).toContain(
      'brought back 4 record(s) the rewind deleted, 2 of them with the record they hang from',
    );
    expect(JSON.parse(undo.stdout)).toMatchObject({
      broughtBack: { done: 4 },
      result: { cameBackAlong: [{ objectApiName: 'AccountContactRelation', count: 2 }] },
    });
  });

  describe('undo, of a rewind whose records someone changed while it was still writing', () => {
    const INTEGRATION = id('005', 66);
    const ACCOUNTS = Array.from({ length: 24 }, (_, n) => id('001', n + 1));

    /** A rewind that gave the accounts their name back, then `by`'s change of `changed` a second later. */
    async function rewoundThenChanged(changed: string[], by: string): Promise<Harness> {
      const h = harness();
      for (const Id of ACCOUNTS.slice(2)) h.org.add('Account', { Id, Name: 'Before' });
      await taken(h, '--name', 'Before UAT');
      clock = T0 + 60_000;
      for (const account of ACCOUNTS) h.org.edit('Account', account, { Name: 'Since' }, COLLEAGUE);
      clock = T0 + 120_000;
      const line = ['--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--yes'];
      const rewound = await h.run('rewind', ...line, '--accept-automation', '--json');
      expect(rewound.code, rewound.stderr).toBe(0);
      for (const account of changed) {
        const row = h.org.all('Account').find(({ Id }) => Id === account);
        const at = Date.parse(String(row?.LastModifiedDate)) + 1_000;
        h.org.edit('Account', account, { Name: 'Theirs' }, by);
        h.org.touch('Account', account, new Date(at).toISOString());
      }
      for (const [Id, Name] of [
        [COLLEAGUE, 'A colleague'],
        [INTEGRATION, 'Data integration'],
      ]) {
        h.org.add('User', { Id, UserType: 'Standard', Name });
      }
      clock += 60_000;
      return h;
    }
    const undo = (h: Harness, ...flags: string[]) =>
      h.run(
        ...['undo', '--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--yes'],
        '--accept-automation',
        ...flags,
      );
    /** How many accounts go by each name. */
    const names = (h: Harness) => {
      const count: Record<string, number> = {};
      for (const { Name } of h.org.all('Account'))
        count[String(Name)] = (count[String(Name)] ?? 0) + 1;
      return count;
    };

    it('leaves what a colleague changed as they made it, exit 3, and offers no second undo that would take it', async () => {
      const h = await rewoundThenChanged(ACCOUNTS.slice(0, 1), COLLEAGUE);

      const first = await undo(h, '--json');

      expect(first.code).toBe(3);
      expect(JSON.parse(first.stdout)).toMatchObject({
        result: { restored: [{ objectApiName: 'Account', restored: 23, keptChangedDuring: 1 }] },
      });
      expect(first.stderr).toContain(
        'kept 1 record(s) changed by someone else while the rewind was still writing',
      );
      expect(names(h)).toEqual({ Theirs: 1, Since: 23 });

      const second = await undo(h, '--json');
      expect(second.code).toBe(1);
      expect(JSON.parse(second.stdout)).toMatchObject({ refusal: { code: 'UNDO_CLOSED' } });
      expect(names(h)).toEqual({ Theirs: 1, Since: 23 });
    });

    it('gives back what an integration dated anew, and names it, exit 0', async () => {
      const h = await rewoundThenChanged(ACCOUNTS, INTEGRATION);

      const { code, stdout, stderr } = await undo(h);

      expect(code, stderr).toBe(0);
      expect(stdout).toContain('Data integration');
      expect(names(h)).toEqual({ Since: 24 });
    });
  });

  it('says under its numbers what a rewind of contacts alone keeps for the relations made since under them, why, and what --accept-outside deletes', async () => {
    // Run for real on a run's own objects, the rewind led with "0 to delete"
    // while a feed item the org's automation made held the contact, and that
    // the contact the account: the flag that deletes them came further down.
    const quiet: ForgeTargetAutomation = {
      objectsRead: ['Account', 'Contact', 'AccountContactRelation'],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 0,
      requests: 0,
    };
    const org = new RelationsOrg();
    org.comesBackOnlyWithParent.add('AccountContactRelation');
    const h = harness({ org, automation: quiet });
    await taken(h, '--name', 'Before the run', '--object', 'Account', '--object', 'Contact');
    clock = T0 + 60_000;
    h.org.add('Account', {
      Id: id('001', 3),
      Name: 'Made by the run',
      LastModifiedById: COLLEAGUE,
    });
    for (const n of [1, 2]) {
      h.org.add('Contact', {
        Id: id('003', n),
        LastName: 'Made by the run',
        AccountId: id('001', 3),
        LastModifiedById: COLLEAGUE,
      });
      h.org.add('AccountContactRelation', {
        Id: id('07k', n),
        AccountId: id('001', 3),
        ContactId: id('003', n),
        LastModifiedById: COLLEAGUE,
      });
    }
    clock = T0 + 120_000;
    const kept =
      '  2 kept of what it would delete: records made since outside the objects named hang from ' +
      'them, or from what they hold, which deleting them would delete too — with ' +
      '--accept-outside, 4 to delete, those records with them';

    for (const command of [
      ['rewind', '--org', 'DEV-SB', '--object', 'Contact', '--dry-run'],
      ['preview', '--org', 'DEV-SB', '--object', 'Contact'],
    ]) {
      const { code, stdout, stderr } = await h.run(...command);
      // The rewind would leave them differing: its dry run ends as it would.
      expect(code, stderr).toBe(command[0] === 'rewind' ? 3 : 0);
      const lines = stdout.split('\n');
      const counts = lines.indexOf('  0 to delete · 0 to give back · 0 to bring back');
      expect(counts, stdout).toBeGreaterThan(0);
      expect(lines[counts + 1]).toBe(kept);
      expect(stdout).not.toContain('nothing to rewind');
    }

    const accepted = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--object',
      'Contact',
      '--accept-outside',
      '--dry-run',
    );
    expect(accepted.stdout).toContain('  4 to delete · 0 to give back · 0 to bring back');
    expect(accepted.stdout).not.toContain('kept of what it would delete');
  });

  it('says without --accept-outside what undo could not bring back once the flag is given, and counts once done what went with the account outside the checkpoint', async () => {
    // Run for real on a checkpoint of accounts alone: the preview said the
    // flag deletes the contact with its account, and not that an undo would
    // bring them back without the contact's relation to an older account; the
    // rewind said two records deleted, the contact its preview had announced
    // in neither.
    const quiet: ForgeTargetAutomation = {
      objectsRead: ['Account', 'Contact', 'AccountContactRelation'],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 0,
      requests: 0,
    };
    const org = new RelationsOrg();
    org.comesBackOnlyWithParent.add('AccountContactRelation');
    const h = harness({ org, automation: quiet });
    await taken(h, '--name', 'Before the run', '--object', 'Account');
    clock = T0 + 60_000;
    h.org.add('Account', { Id: id('001', 3), Name: 'Made since', LastModifiedById: COLLEAGUE });
    h.org.add('Contact', {
      Id: id('003', 1),
      LastName: 'Made since',
      AccountId: id('001', 3),
      LastModifiedById: COLLEAGUE,
    });
    for (const [n, to] of [
      [1, id('001', 3)],
      [2, id('001', 1)],
    ] as const) {
      h.org.add('AccountContactRelation', {
        Id: id('07k', n),
        AccountId: to,
        ContactId: id('003', 1),
        IsDirect: n === 1,
        LastModifiedById: COLLEAGUE,
      });
    }
    clock = T0 + 120_000;

    const { stdout, stderr } = await h.run('preview', '--org', 'DEV-SB');

    expect(stdout, stderr).toContain(
      "with --accept-outside, 1 to delete, those records with them, and undo couldn't bring back " +
        'AccountContactRelation 1: that rewind is refused without --accept-no-undo',
    );

    const done = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before the run',
      '--yes',
      '--accept-outside',
      '--accept-no-undo',
    );

    expect(done.code, done.stderr + done.stdout).toBe(0);
    expect(done.stdout + done.stderr).toContain(
      '  deleted with them, outside the checkpoint: Contact 1',
    );
  });
});

describe('sandforge-checkpoint, a sandbox marked Staging', () => {
  const REWIND = ['rewind', '--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--accept-automation'];
  const UNDO = ['undo', '--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--accept-automation'];
  const WORDS = 'DEV-SB is a sandbox marked Staging, which may hold real data.';

  it('asks before a rewind there: --yes is refused until --accept-staging, its dry run and its preview say so, and the question itself says it', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    demo(h);
    const before = stateOf(h.org);
    // Marked in the editor since the checkpoint, which the command line took.
    await keepStagingMark(ORG_ID, true, { root: h.storeDir });
    const refusal = stagingRefusal('DEV-SB', 'rewind');

    const refused = await h.run(...REWIND, '--yes', '--json');
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout)).toEqual({ refusal });

    const dry = await h.run(...REWIND, '--dry-run', '--json');
    expect(JSON.parse(dry.stdout)).toMatchObject({
      staging: true,
      wouldBeRefusedCodes: ['STAGING_UNCONFIRMED'],
    });
    expect(dry.stderr).toContain(
      `  a rewind with --yes would be refused (STAGING_UNCONFIRMED): ${refusal.message}`,
    );
    const preview = await h.run('preview', '--org', 'DEV-SB', '--checkpoint', 'Before UAT');
    expect(preview.stdout).toContain('a rewind with --yes would be refused (STAGING_UNCONFIRMED)');

    const asked = await h.run(...REWIND);
    expect(asked.code).toBe(2);
    expect(asked.stderr).toContain(`${WORDS} Rewind DEV-SB to 'Before UAT': it deletes`);
    expect(stateOf(h.org)).toEqual(before);
    expect(journalsOf(h, checkpoint)).toEqual([]);

    const accepted = await h.run(...REWIND, '--yes', '--accept-staging', '--json');
    expect(accepted.code, accepted.stderr).toBe(0);
  });

  it('asks before its undo too, before the org is reached', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    demo(h);
    const beforeRewind = stateOf(h.org);
    expect((await h.run(...REWIND, '--yes')).code).toBe(0);
    await keepStagingMark(ORG_ID, true, { root: h.storeDir });
    clock += 60_000;
    const connected = h.connected.length;

    const refused = await h.run(...UNDO, '--yes', '--json');
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout)).toEqual({ refusal: stagingRefusal('DEV-SB', 'undo') });
    expect(h.connected.length).toBe(connected);
    const asked = await h.run(...UNDO);
    expect(asked.code).toBe(2);
    expect(asked.stderr).toContain(`${WORDS} Type DEV-SB to undo its rewind:`);

    const accepted = await h.run(...UNDO, '--yes', '--accept-staging');
    expect(accepted.code, accepted.stderr).toBe(0);
    expect(stateOf(h.org).live).toEqual(beforeRewind.live);
  });

  it('asks nothing of a rewind that deletes nothing there, nor once the mark is taken off', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    clock = T0 + 60_000;
    h.org.edit('Account', id('001', 1), { Name: 'Renamed' }, COLLEAGUE);
    clock = T0 + 120_000;
    h.org.ticking = true;
    await keepStagingMark(ORG_ID, true, { root: h.storeDir });

    const given = await h.run(...REWIND, '--yes');
    expect(given.code, given.stderr).toBe(0);

    clock += 60_000;
    demo(h);
    await keepStagingMark(ORG_ID, false, { root: h.storeDir });
    const unmarked = await h.run(...REWIND, '--yes');
    expect(unmarked.code, unmarked.stderr).toBe(0);
  });
});

describe('sandforge-checkpoint undo', () => {
  it('takes the org’s last rewind back, by the checkpoint it went back to: exit 0, the org as before the rewind; then has nothing left to undo', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    demo(h);
    const beforeRewind = stateOf(h.org);
    const rewound = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--json',
    );
    expect(rewound.code, rewound.stderr).toBe(0);
    const { rewindId } = JSON.parse(rewound.stdout) as RewindJson;
    clock += 60_000;

    const asked = await h.run('undo', '--org', 'DEV-SB');
    expect(asked.code).toBe(2);
    expect(asked.stdout).toContain(
      `undo the rewind ${rewindId} of DEV-SB to 'Before UAT' (open until `,
    );
    expect(asked.stdout).toContain('it brings back 1 record(s) the rewind deleted');
    // The question, on stderr, then where it stops with no terminal to answer it.
    expect(asked.stderr).toContain('Type DEV-SB to undo its rewind:');
    expect(asked.stderr).toContain('give --yes');

    const { code, stdout, stderr } = await h.run(
      'undo',
      '--org',
      'DEV-SB',
      '--checkpoint',
      checkpoint.checkpointId,
      '--yes',
      '--accept-automation',
      '--json',
    );

    expect(code, stderr).toBe(0);
    expect(stateOf(h.org).live).toEqual(beforeRewind.live);
    const answer = JSON.parse(stdout) as RewindJson & Record<string, unknown>;
    expect(answer).toMatchObject({ rewindId, status: 'success', residual: [] });
    expect(answer).not.toHaveProperty('cannotUndo');
    expect(answer).not.toHaveProperty('undo');
    expect(stderr).toContain("DEV-SB is back as it was before its rewind to 'Before UAT'.");
    expect((await h.store.read(checkpoint.checkpointId))?.checkpoint?.lastRewind?.undoneAt).toEqual(
      expect.any(String),
    );

    const again = await h.run('undo', '--org', 'DEV-SB', '--json');
    expect(again.code).toBe(1);
    expect(JSON.parse(again.stdout)).toMatchObject({ refusal: { code: 'NOT_FOUND' } });
  });

  it('is refused while the org may still run a delete of the rewind that got no answer, with when to ask again, and brings back afterwards what that delete took', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    demo(h);
    const beforeRewind = stateOf(h.org);
    const real = h.org.destroy.bind(h.org);
    let landed: (() => Promise<unknown>) | undefined;
    vi.spyOn(h.org, 'destroy').mockImplementationOnce((objectApiName, ids) => {
      landed = () => real(objectApiName, ids);
      return Promise.reject(new Error('socket hang up'));
    });
    const line = ['--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--yes', '--accept-automation'];
    const rewound = await h.run('rewind', ...line, '--json');
    // It asked the org again, and sent the delete a second time.
    expect(rewound.code, rewound.stdout).toBe(0);

    const early = await h.run('undo', ...line, '--json');
    // The org goes on with the call, which nothing answers any more.
    await landed?.();

    expect(early.code).toBe(1);
    expect(JSON.parse(early.stdout)).toEqual({
      refusal: {
        code: 'RUN_WRITING',
        message: expect.stringMatching(
          /^The org may not be through with the rewind of DEV-SB: 1 Case .* No record was written\.$/,
        ) as string,
        retryAt: expect.stringMatching(/Z$/) as string,
      },
    });

    clock += 11 * 60_000;
    vi.setSystemTime(Date.now() + 11 * 60_000);
    const { code, stderr } = await h.run('undo', ...line);
    expect(code, stderr).toBe(0);
    expect(stateOf(h.org).live).toEqual(beforeRewind.live);
  });

  it('is refused once DataOps masked what it would bring back: before the question, exit 1, and with --yes beside every other refusal, nothing written; --accept-unmask lets it through', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    demo(h);
    const beforeRewind = stateOf(h.org);
    const line = ['--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--yes'];
    const rewound = await h.run('rewind', ...line, '--accept-automation', '--json');
    expect(rewound.code, rewound.stderr).toBe(0);
    clock += 60_000;
    // The case the rewind deleted was in the recycle bin while cases were masked.
    await markDataChange(
      ORG_ID,
      { kind: 'masked', fields: ['Case.Subject', 'Lead.Email'] },
      { root: h.store.root, now: new Date(clock) },
    );
    const before = stateOf(h.org);

    const asked = await h.run('undo', '--org', 'DEV-SB', '--json');
    expect(asked.code).toBe(1);
    expect(asked.stderr).not.toContain('Type DEV-SB');
    const refusal = {
      code: 'REWIND_PREDATES_ERASURE',
      message: expect.stringMatching(
        /^DataOps masked Case\.Subject in DEV-SB on .* UTC, after this rewind: .* give --accept-unmask to sandforge checkpoint undo, to undo the rewind all the same\. No record was written\.$/,
      ) as unknown,
      reasons: [
        { code: 'maskedSince', names: ['Case.Subject'], at: expect.any(String) as unknown },
      ],
    };
    expect(JSON.parse(asked.stdout)).toEqual({ refusal });

    const scripted = await h.run('undo', ...line, '--json');
    expect(scripted.code).toBe(1);
    expect(JSON.parse(scripted.stdout)).toMatchObject({
      refusal,
      wouldBeRefusedCodes: ['REWIND_PREDATES_ERASURE', 'AUTOMATION'],
    });
    expect(stateOf(h.org)).toEqual(before);

    const accepted = await h.run('undo', ...line, '--accept-automation', '--accept-unmask');
    expect(accepted.code, accepted.stderr).toBe(0);
    expect(accepted.stdout).toContain('brought back as --accept-unmask asks: Case.Subject');
    expect(stateOf(h.org).live).toEqual(beforeRewind.live);
  });

  it('asks its question all the same of a masking it only may bring back, which the undo then settles in the recycle bin', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    demo(h);
    const line = ['--org', 'DEV-SB', '--checkpoint', 'Before UAT', '--yes'];
    const rewound = await h.run('rewind', ...line, '--accept-automation', '--json');
    expect(rewound.code, rewound.stderr).toBe(0);
    const { rewindId } = JSON.parse(rewound.stdout) as RewindJson;
    // As SandForge wrote it before 1.94: what went outside the checkpoint unnamed.
    const folder = h.store.folderOf(ORG_ID, checkpoint.checkpointId);
    const journal = join(rewindDirOf(folder, rewindId), 'journal.ndjson');
    writeFileSync(journal, readFileSync(journal, 'utf8').replace(/,"outside":\[[^\]]*\]/g, ''));
    clock += 60_000;
    await markDataChange(
      ORG_ID,
      { kind: 'masked', fields: ['Lead.Email'] },
      { root: h.store.root, now: new Date(clock) },
    );

    const asked = await h.run('undo', '--org', 'DEV-SB');
    expect(asked.stderr).toContain('Type DEV-SB to undo its rewind:');

    const { code, stderr } = await h.run('undo', ...line, '--accept-automation');
    expect(code, stderr).toBe(0);
  });

  it('says apart, accepted, the fields it may bring back of records outside the checkpoint', () => {
    const maskedSince = {
      fields: ['Case.Subject', 'Task.Description'],
      mayComeBack: ['Task.Description'],
      at: '2026-10-22T14:09:00.000Z',
    };

    const lines = undoChangedSinceLines(
      { maskedSince },
      { acceptUnmask: true, acceptErased: false },
    );

    expect(lines).toEqual([
      expect.stringMatching(/, brought back as --accept-unmask asks: Case\.Subject$/),
      expect.stringMatching(
        /, of records outside the checkpoint it may bring back, as --accept-unmask asks: Task\.Description$/,
      ),
    ]);
    expect(
      undoChangedSinceLines({ maskedSince }, { acceptUnmask: false, acceptErased: true }),
    ).toEqual([]);
  });

  it('says, before it asks, the record its rewind said Undo couldn’t bring back apart from those it brings back', async () => {
    const h = harness();
    // Salesforce undeletes a case of this org only with its parent: deleted on its own, it stays.
    h.org.comesBackOnlyWithParent.add('Case');
    await taken(h, '--name', 'Before UAT');
    clock = T0 + 60_000;
    h.org.add('Case', { Id: id('500', 2), Subject: 'New', LastModifiedById: COLLEAGUE });
    clock = T0 + 120_000;
    h.org.ticking = true;
    const rewound = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--accept-no-undo',
      '--json',
    );
    expect(rewound.code, rewound.stderr).toBe(0);
    expect((JSON.parse(rewound.stdout) as { undo: { cannot: unknown[] } }).undo.cannot).toEqual([
      expect.objectContaining({ count: 1 }),
    ]);
    clock += 60_000;

    const asked = await h.run('undo', '--org', 'DEV-SB');

    expect(asked.stdout).toContain(
      'it brings back 0 record(s) the rewind deleted — and tries 1 more, which the rewind said ' +
        "Undo couldn't bring back —, gives",
    );
  });

  it('still takes back the rewind that wrote, after a later rewind the org refused every write of: exit 0, the org as before the first', async () => {
    const h = harness();
    h.org.add('Case', { Id: id('500', 3), Subject: 'Emptied' });
    const checkpoint = await taken(h, '--name', 'Before UAT');
    demo(h);
    const rewind = () =>
      h.run(
        'rewind',
        '--org',
        'DEV-SB',
        '--checkpoint',
        'Before UAT',
        '--yes',
        '--accept-automation',
        '--json',
      );
    const first = await rewind();
    expect(first.code, first.stderr).toBe(0);
    const { rewindId } = JSON.parse(first.stdout) as RewindJson;
    // Deleted since, then emptied from the bin: still listed there, the org
    // answers its undelete that it is not in it, and nothing else differs.
    clock += 60_000;
    h.org.trash('Case', id('500', 3), COLLEAGUE);
    h.org.empty(id('500', 3));
    const second = await rewind();
    expect(second.code, second.stderr).toBe(1);
    expect(JSON.parse(second.stdout)).toMatchObject({
      status: 'failure',
      broughtBack: { done: 0 },
    });
    expect(JSON.parse(second.stdout)).not.toHaveProperty('removedJournals');
    expect(second.stderr).not.toContain('deleted the journal of rewind');
    expect(journalsOf(h, checkpoint)).toEqual([rewindId]);
    clock += 60_000;

    const asked = await h.run('undo', '--org', 'DEV-SB');
    expect(asked.code).toBe(2);
    expect(asked.stdout).toContain(
      `undo the rewind ${rewindId} of DEV-SB to 'Before UAT' (open until `,
    );

    const { code, stdout, stderr } = await h.run(
      'undo',
      '--org',
      'DEV-SB',
      '--checkpoint',
      checkpoint.checkpointId,
      '--yes',
      '--accept-automation',
      '--json',
    );

    expect(code, stderr).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ rewindId, status: 'success', residual: [] });
    // The colleague's work back, but for the case they deleted since.
    expect(stateOf(h.org).live).toEqual({
      Account: [
        { Id: id('001', 1), Name: 'Renamed', Subject: null },
        { Id: id('001', 2), Name: 'Renamed too', Subject: null },
      ],
      Case: [{ Id: id('500', 2), Name: null, Subject: 'New' }],
    });
  });

  it('asks to send back to the recycle bin what the rewind brought back alone, never a record the bin no longer gave back to it', async () => {
    const h = harness();
    h.org.add('Case', { Id: id('500', 3), Subject: 'Emptied' });
    await taken(h, '--name', 'Before UAT');
    demo(h);
    // Deleted since, then emptied from the bin: still listed there, the org
    // answers its undelete that it is not in it.
    h.org.trash('Case', id('500', 3), COLLEAGUE);
    h.org.empty(id('500', 3));
    const rewound = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--json',
    );
    expect(rewound.code, rewound.stderr).toBe(3);
    expect(JSON.parse(rewound.stdout)).toMatchObject({ broughtBack: { planned: 2, done: 1 } });
    clock += 60_000;

    const asked = await h.run('undo', '--org', 'DEV-SB');

    expect(asked.code).toBe(2);
    expect(asked.stdout).toContain('sends 1 record(s) it brought back to the recycle bin');
  });

  it('says an undo stopped before it wrote anything in one sentence, exit 130, the rewind still to undo', async () => {
    // Stopped before its first write, it said "The undo was stopped before it
    // wrote anything to the org.", and the page "Stopped part way".
    const h = harness({
      sending: (request) => {
        if (request.type === 'checkpoint:undo') process.emit('SIGINT');
        return request;
      },
    });
    const checkpoint = await taken(h, '--name', 'Before UAT');
    demo(h);
    const rewound = await h.run(
      'rewind',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--yes',
      '--accept-automation',
      '--json',
    );
    expect(rewound.code, rewound.stderr).toBe(0);
    clock += 60_000;
    const afterRewind = stateOf(h.org);

    const stopped = await h.run(
      'undo',
      '--org',
      'DEV-SB',
      '--checkpoint',
      checkpoint.checkpointId,
      '--yes',
      '--accept-automation',
      '--json',
    );

    const said =
      'Stopped before it wrote anything: DEV-SB is as the rewind left it, and the rewind can ' +
      'still be undone.';
    expect(stopped.code, stopped.stderr).toBe(130);
    expect(JSON.parse(stopped.stdout)).toEqual({ refusal: { code: 'CANCELLED', message: said } });
    expect(stopped.stderr).toContain(said);
    expect(stopped.stderr).not.toContain('The undo was stopped before it wrote anything');
    expect(stateOf(h.org)).toEqual(afterRewind);
    expect(
      (await h.store.read(checkpoint.checkpointId))?.checkpoint?.lastRewind?.undoneAt,
    ).toBeUndefined();
  });
});

describe('sandforge-checkpoint export and import', () => {
  /** A teammate's store, and where the file goes. */
  function elsewhere(): { store: string; file: string } {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-checkpoint-team-'));
    dirs.push(dir);
    return { store: join(dir, 'store'), file: join(dir, 'before-uat.sfcheckpoint') };
  }

  /** The key an export showed on stderr. */
  function keyShown(stderr: string): string {
    const key = /key, shown this once and kept nowhere: ([A-Z2-7-]+)/.exec(stderr)?.[1];
    if (key === undefined) throw new Error(`no key shown: ${stderr}`);
    return key;
  }

  it('exports a checkpoint without reaching the org, its key on stderr alone, and imports it into another store with --key-env, where it is listed; the same file again is left as it is', async () => {
    const h = harness();
    const checkpoint = await taken(h, '--name', 'Before UAT');
    const team = elsewhere();
    const connected = h.connected.length;

    const out = await h.run(
      'export',
      '--org',
      'DEV-SB',
      '--checkpoint',
      'Before UAT',
      '--out',
      team.file,
      '--json',
    );

    expect(out.code).toBe(0);
    expect(h.connected.length).toBe(connected);
    const key = keyShown(out.stderr);
    expect(out.stdout.includes(key)).toBe(false);
    expect(out.stdout.includes(key.replaceAll('-', ''))).toBe(false);
    expect(JSON.parse(out.stdout)).toMatchObject({
      checkpoint: { id: checkpoint.checkpointId, name: 'Before UAT', org: 'DEV-SB' },
      file: team.file,
      records: 3,
      objects: 2,
      keyShown: true,
    });
    expect(out.stderr).toContain(
      'Anyone who has this file and its key can read the 3 records it holds of DEV-SB, ' +
        'personal data among them. Send the key another way than the file, and only to people ' +
        'who already see all data in DEV-SB.',
    );
    expect(out.stderr).toContain('The file does not expire: delete it once it has served.');

    vi.stubEnv('SANDFORGE_TEAM_KEY', key.toLowerCase());
    try {
      const into = await h.runIn(
        team.store,
        'import',
        '--org',
        'DEV-SB',
        '--file',
        team.file,
        '--key-env',
        'SANDFORGE_TEAM_KEY',
        '--keep-days',
        '7',
        '--json',
      );
      expect(into.code).toBe(0);
      const answer = JSON.parse(into.stdout) as { expiresAt: string };
      expect(answer).toMatchObject({
        outcome: 'imported',
        checkpoint: { id: checkpoint.checkpointId, name: 'Before UAT', org: 'DEV-SB' },
        records: 3,
        objects: 2,
      });
      const kept = Date.parse(answer.expiresAt) - Date.now();
      expect(kept).toBeGreaterThan(7 * 24 * 60 * 60_000 - 60_000);
      expect(kept).toBeLessThanOrEqual(7 * 24 * 60 * 60_000);
      expect(into.stderr).toContain(`the file holds checkpoint ${checkpoint.checkpointId}`);
      expect(into.stderr).toContain('the lock is per machine. Agree on who rewinds.');
      expect(`${into.stdout}${into.stderr}`.includes(key)).toBe(false);

      const listed = await h.runIn(team.store, 'list', '--org', 'DEV-SB', '--json');
      expect(JSON.parse(listed.stdout)).toEqual([
        expect.objectContaining({ id: checkpoint.checkpointId, valid: true }),
      ]);

      const again = await h.runIn(
        team.store,
        'import',
        '--org',
        'DEV-SB',
        '--file',
        team.file,
        '--key-env',
        'SANDFORGE_TEAM_KEY',
      );
      expect(again.code).toBe(0);
      expect(again.stdout).toContain('is kept on this machine already, the same: left as it is');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('asks the org before the key: a file of another org is refused, exit 1, where a key asked first would have stopped at its question', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    const team = elsewhere();
    expect((await h.run('export', '--org', 'DEV-SB', '--out', team.file)).code).toBe(0);
    // The alias reaches another org now, which says so itself.
    h.answersAs(REFRESHED_ORG_ID);
    h.org.edit('Organization', ORG_ID, { Id: REFRESHED_ORG_ID });

    const into = await h.runIn(
      team.store,
      'import',
      '--org',
      'DEV-SB',
      '--file',
      team.file,
      '--json',
    );

    expect(into.code).toBe(1);
    expect(JSON.parse(into.stdout)).toMatchObject({ refusal: { code: 'OTHER_ORG' } });
    // The way that file goes into this org, said as a command to run.
    expect(into.stderr).toContain(
      'pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts replay --file ' +
        `${typedWord(team.file)} --target DEV-SB --dry-run`,
    );
    expect(into.stderr).not.toContain('Key of the file');
    expect(existsSync(team.store) ? readdirSync(team.store) : []).toEqual([]);
  });

  it('asks the key on a terminal alone: with none, and no --key-env, it stops at its question, exit 2, having imported nothing', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    const team = elsewhere();
    expect((await h.run('export', '--org', 'DEV-SB', '--out', team.file)).code).toBe(0);

    const into = await h.runIn(team.store, 'import', '--org', 'DEV-SB', '--file', team.file);

    expect(into.code).toBe(2);
    expect(into.stderr).toContain(
      'Key of the file (not shown as you type it):\nno terminal to type it on: give --key-env VAR',
    );
    expect(existsSync(team.store) ? readdirSync(team.store) : []).toEqual([]);
  });

  it('refuses a key on the line in place of a variable, and a variable that holds no key, exit 2 without repeating either, nothing on stdout', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    const team = elsewhere();
    const key = 'ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23-4567-ABCD-EFGH-IJKL-MNOP-QRSQ';

    // With its dashes, and without them, where it reads as a name a variable could have.
    for (const given of [key, key.replaceAll('-', '')]) {
      const onLine = await h.run(
        'export',
        '--org',
        'DEV-SB',
        '--out',
        team.file,
        '--key-env',
        given,
      );
      expect(onLine.code).toBe(2);
      expect(onLine.stdout).toBe('');
      expect(onLine.stderr).toContain('--key-env takes the name of an environment variable');
      expect(onLine.stderr.includes('ABCD')).toBe(false);
    }

    vi.stubEnv('SANDFORGE_TEAM_KEY', 'hunter2-not-a-key');
    try {
      const wrong = await h.run(
        'export',
        '--org',
        'DEV-SB',
        '--out',
        team.file,
        '--key-env',
        'SANDFORGE_TEAM_KEY',
        '--json',
      );
      expect(wrong.code).toBe(2);
      expect(wrong.stdout).toBe('');
      expect(wrong.stderr).toContain('SANDFORGE_TEAM_KEY holds no key SandForge reads');
      expect(wrong.stderr.includes('hunter2')).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(existsSync(team.file)).toBe(false);
  });

  it('refuses an export over a file there already, and an import with another key than the file’s, exit 1', async () => {
    const h = harness();
    await taken(h, '--name', 'Before UAT');
    const team = elsewhere();
    expect((await h.run('export', '--org', 'DEV-SB', '--out', team.file)).code).toBe(0);

    const over = await h.run('export', '--org', 'DEV-SB', '--out', team.file, '--json');
    expect(over.code).toBe(1);
    expect(JSON.parse(over.stdout)).toMatchObject({ refusal: { code: 'EXPORT_EXISTS' } });

    vi.stubEnv('SANDFORGE_TEAM_KEY', 'A'.repeat(52));
    try {
      const into = await h.runIn(
        team.store,
        'import',
        '--org',
        'DEV-SB',
        '--file',
        team.file,
        '--key-env',
        'SANDFORGE_TEAM_KEY',
        '--json',
      );
      expect(into.code).toBe(1);
      expect(JSON.parse(into.stdout)).toMatchObject({ refusal: { code: 'IMPORT_KEY' } });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
