import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEFAULT_ROBUSTNESS_CONFIG,
  picklistValuesRewritten,
  type BaseMessage,
  type CheckpointReplayChoices,
  type CheckpointReplayLink,
  type ForgeTargetAutomation,
  type FrozenLoadReportInfo,
  type FrozenReplayInfo,
  type FrozenLoadPlanInfo,
} from '@sandforge/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getJsforceConnection } from '../../core/connection/ConnectionHelper.js';
import { BackgroundOperationRegistry } from '../../core/engine/BackgroundOperationRegistry.js';
import { ProductionGuard } from '../../core/precheck/ProductionGuard.js';
import { ConfigStore } from '../../core/storage/ConfigStore.js';
import { AuditTrailStore } from '../../modules/audit/auditTrail.js';
import { markDataChange, type DataChange } from '../../modules/checkpoint/dataChangeMarks.js';
import { dataChangeOrgOfRegistry, keepDataChange } from '../../modules/dataops/dataChangesKept.js';
import {
  openCheckpointStore,
  type OrgCheckpointStore,
} from '../../modules/checkpoint/OrgCheckpointStore.js';
import { ReplayStore } from '../../modules/checkpoint/replay/replayStore.js';
import { loadRequestsEstimate } from '../../modules/frozendataset/loadRequests.js';
import { InMemoryConfigStoreBackend } from '../../test/InMemoryConfigStoreBackend.js';
import { inboundRequest } from '../../test/mockFactories.js';
import {
  CHECKPOINT_ID,
  REPLAYING_USER,
  ReplayTargetOrg,
  SOURCE_ORG_ID,
  TARGET_ORG_ID,
  describedFields,
  fabricateCheckpoint,
  idOf,
  steppedClock,
  type FabricatedObject,
  type ReplayTargetOptions,
} from '../../test/replayOrgs.js';
import { orgError } from '../../test/memoryRemovalOrg.js';
import { MOST_WIRE_CHARS, wireLength } from '../../test/sampleSourceOrg.js';
import { LONG, startReading, textsRead } from '../../test/textsRead.js';
import type {
  BeforeRunAsk,
  BeforeRunCheckpoints,
} from '../../modules/checkpoint/beforeRunCheckpoint.js';
import { FrozenDatasetHandler } from './FrozenDatasetHandler.js';
import type { HandlerDeps, InboundRequest } from './HandlerTypes.js';
import { fieldsClassified } from '../../test/noFieldClassified.js';

vi.mock('../../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../core/connection/ConnectionHelper.js', () => ({
  getJsforceConnection: vi.fn(),
}));

// Slow on the texts of the test that cancels a replay among them, as ever on the others.
vi.mock('../../modules/dataops/textRedaction.js', async (original) =>
  (await import('../../test/textsRead.js')).longText(original),
);
vi.mock('../../modules/dataops/shortTextRedaction.js', async (original) =>
  (await import('../../test/textsRead.js')).shortText(original),
);

/** The other org a replay writes to, through the writer the handler builds. */
const writes = vi.hoisted(() => ({ target: undefined as ReplayTargetOrg | undefined }));
vi.mock('../../modules/frozendataset/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../modules/frozendataset/index.js')>();
  return {
    ...actual,
    createBulkDmlWriter: () => {
      if (!writes.target) throw new Error('No target to write to');
      return writes.target.writer();
    },
  };
});

/*
 * A checkpoint replayed into another org through the real Frozen handler and
 * the real loader: the checkpoint as a take leaves it, the other org reading
 * and refusing as an org does (`replayOrgs.ts`), the replay's files in a
 * folder of the test's own. The org is registered in this window under an id
 * of its own, as the panel registers one; the command line registers it by
 * its Organization Id.
 */

/** The id the window registers the other org under. */
const REGISTERED = 'org-target-window';

/** The user who owned the checkpoint's records, whom the other org does not hold. */
const OWNER = idOf('005', 7);

const CHOICES: CheckpointReplayChoices = {
  owners: 'same',
  customSettings: false,
  mask: false,
  contactPoints: 'neutralized',
  objects: [],
  excluded: [],
  link: [],
};

/** What the other org runs as records are written: nothing. */
const NOTHING_RUNS: ForgeTargetAutomation = {
  objectsRead: ['Account', 'Contact'],
  objects: [],
  bypassGrants: [],
  unread: [],
  conditionsNotRead: 0,
  conditionsBound: 25,
  requests: 1,
};

/** What the other org has left today: a scratch org's storage, and requests to spare. */
const LIMITS = {
  DataStorageMB: { Max: 200, Remaining: 180 },
  DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
  DailyBulkApiBatches: { Max: 15_000, Remaining: 15_000 },
};

const dirs: string[] = [];

interface World {
  dir: string;
  store: OrgCheckpointStore;
  replays: ReplayStore;
  target: ReplayTargetOrg;
  configStore: ConfigStore;
  handler: FrozenDatasetHandler;
  deps: HandlerDeps;
  /** Every statement the other org was sent, in order. */
  asked: string[];
  /** Every object the other org was asked to describe, in order. */
  described: string[];
  /** Every Tooling statement the other org was sent, in order. */
  toolingAsked: string[];
  /** The fields the other org classifies in GDPR, by object. */
  classified: Record<string, string[]>;
  /** The objects the other org will not say the classification of to the user who replays. */
  classificationRefused?: string[];
}

/** Two accounts and two contacts under each, owned by a user of the checkpoint's org. */
function accountsAndContacts() {
  const accounts = [1, 2].map((n) => ({
    Id: idOf('001', n),
    Name: `SFENV replay ${n}`,
    Phone: '+1 555 0100',
    OwnerId: OWNER,
  }));
  const contacts = [1, 2, 3, 4].map((n) => ({
    Id: idOf('003', n),
    LastName: `SFENV replay ${n}`,
    Email: `person.${n}@example.com`,
    AccountId: accounts[n <= 2 ? 0 : 1].Id,
    OwnerId: OWNER,
  }));
  return [
    { objectApiName: 'Account', rows: accounts },
    { objectApiName: 'Contact', rows: contacts },
    // A file, whose content a checkpoint does not keep.
    { objectApiName: 'ContentDocument', rows: [{ Id: idOf('069', 1), Title: 'Signed contract' }] },
  ];
}

/**
 * The other org as jsforce shows it: its records, reads and deletes through
 * the memory org, its describes as the replay's fixture gives them, what it
 * has left today, and the user the session writes as.
 */
function connectionOf(
  world: Pick<World, 'target' | 'asked' | 'described'> &
    Partial<Pick<World, 'toolingAsked' | 'classified' | 'classificationRefused'>>,
) {
  const { target } = world;
  const org = target.org;
  return {
    get version() {
      return org.version;
    },
    request: async (request: { method: string; url: string }) =>
      /\/limits\/?$/.test(request.url) ? LIMITS : org.request(request),
    query: async (soql: string, options?: { scanAll?: boolean }) => {
      world.asked.push(soql);
      // jsforce sends the statement in the URL, and the org refuses one past
      // what it holds, with the code jsforce builds from the status.
      if (wireLength(soql) > MOST_WIRE_CHARS) {
        throw orgError('ERROR_HTTP_431', 'Request Header Fields Too Large');
      }
      return org.query(soql, options);
    },
    queryMore: (url: string) => org.queryMore(url),
    describe: async (objectApiName: string) => {
      world.described.push(objectApiName);
      // As an org describes them: each field with its label.
      const own = target.describeOf(objectApiName);
      return {
        ...((await org.describe(objectApiName)) as Record<string, unknown>),
        ...own,
        label: objectApiName,
        fields: own.fields.map((field) => ({ label: field.name, ...field })),
      };
    },
    describeGlobal: () => org.describeGlobal(),
    tooling: {
      // `FieldDefinition` answers the fields the org classifies, each row with its object.
      query: async (soql: string) => {
        world.toolingAsked?.push(soql);
        // An org refuses the statement whole, not the row of one object of it.
        if (
          /FROM FieldDefinition/.test(soql) &&
          world.classificationRefused?.some((object) => soql.includes(`'${object}'`))
        ) {
          throw orgError('INSUFFICIENT_ACCESS', 'insufficient access rights on object id');
        }
        return fieldsClassified(soql, world.classified ?? {}, 'GDPR');
      },
      queryMore: async () => ({ totalSize: 0, done: true, records: [] }),
      describeGlobal: async () => ({ sobjects: [] }),
    },
    sobject: (objectApiName: string) => ({
      create: (records: Array<Record<string, unknown>>) => org.create(objectApiName, records),
      update: (records: Array<Record<string, unknown>>) => org.update(objectApiName, records),
      destroy: (ids: string[]) => org.destroy(objectApiName, ids),
    }),
    soap: {
      getServerTimestamp: async () => ({ timestamp: await org.serverTime() }),
      getUserInfo: async () => ({ userId: target.runningUserId }),
      undelete: (ids: string[]) => org.undelete(ids),
    },
  };
}

/** A handler, the checkpoint and the other org, each in the test's own folder. */
async function worldOf(
  options: {
    target?: ReplayTargetOptions;
    /** The id the window registers the other org under: {@link REGISTERED} unless told. */
    registeredAs?: string;
    orgType?: string;
    staging?: boolean;
    /** A checkpoint SandForge 1.80 took of a sandbox: no annex, no data storage. */
    before181?: boolean;
    /** The checkpoint's records: {@link accountsAndContacts} unless given. */
    objects?: FabricatedObject[];
    /** The objects whose classification the take kept: none unless given. */
    classificationKept?: string[];
  } = {},
): Promise<World> {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-replay-'));
  dirs.push(dir);
  const opened = openCheckpointStore({
    root: join(dir, 'checkpoints'),
    locksDir: join(dir, 'locks'),
  });
  if (!('store' in opened)) throw new Error(`The store cannot be opened: ${opened.refusal.reason}`);
  await fabricateCheckpoint(opened.store, {
    objects: options.objects ?? accountsAndContacts(),
    ...(options.before181 ? { org: { dataStorageMaxMB: undefined } } : {}),
    annex: options.before181
      ? undefined
      : {
          recordTypes: [],
          users: [
            {
              id: OWNER,
              username: 'ada@example.com.dev1',
              name: 'Ada Admin',
              isActive: true,
              userType: 'Standard',
            },
          ],
          queues: [],
          ...(options.classificationKept
            ? {
                classification: {
                  objects: options.classificationKept.map((objectApiName) => ({
                    objectApiName,
                    fields: {},
                  })),
                  refused: [],
                },
              }
            : {}),
        },
  });
  const configStore = new ConfigStore(new InMemoryConfigStoreBackend());
  configStore.initialize();
  const target = new ReplayTargetOrg(options.target);
  writes.target = target;
  const world: World = {
    dir,
    store: opened.store,
    replays: new ReplayStore({ root: join(dir, 'replays') }),
    target,
    configStore,
    asked: [],
    described: [],
    toolingAsked: [],
    classified: {},
  } as unknown as World;
  vi.mocked(getJsforceConnection).mockImplementation(async () => connectionOf(world) as never);
  let n = 0;
  const deps: HandlerDeps = {
    log: vi.fn(),
    broker: { postToWebview: vi.fn() } as unknown as HandlerDeps['broker'],
    stateSync: {} as HandlerDeps['stateSync'],
    orgManager: {
      getOrg: vi.fn(() => ({
        id: options.registeredAs ?? REGISTERED,
        orgType: options.orgType ?? 'Scratch',
        ...(options.staging ? { staging: true } : {}),
        alias: 'TARGET',
        username: 'replayer@example.com.uat',
        orgId: target.organizationId,
        instanceUrl: 'https://example-target.scratch.my.salesforce.com',
      })),
      getAllOrgs: vi.fn(() => []),
    } as unknown as HandlerDeps['orgManager'],
    orgRegistry: {} as HandlerDeps['orgRegistry'],
    configStore,
    secretVault: {} as HandlerDeps['secretVault'],
    authProvider: {} as HandlerDeps['authProvider'],
    sfdxBridge: {} as HandlerDeps['sfdxBridge'],
    infraServices: { productionGuard: new ProductionGuard() } as unknown as NonNullable<
      HandlerDeps['infraServices']
    >,
    nextId: () => String(++n),
  };
  const handler = new FrozenDatasetHandler(deps);
  handler.setTargetAutomation({ read: vi.fn(async () => NOTHING_RUNS) });
  handler.setReplayStores({ checkpoints: () => [world.store], replays: world.replays });
  world.handler = handler;
  world.deps = deps;
  return world;
}

type Posted = BaseMessage & { payload: Record<string, unknown> };

/** Send a request to the handler, and the messages it answered with, by type. */
async function send(
  world: World,
  type: string,
  payload: Record<string, unknown>,
  registeredAs = REGISTERED,
): Promise<(of: string) => Posted[]> {
  const id = `wv-${type}-${Math.random().toString(36).slice(2, 8)}`;
  await world.handler.handle(
    inboundRequest({
      id,
      type,
      timestamp: Date.now(),
      payload: { targetOrgId: registeredAs, ...payload },
    } as BaseMessage) as InboundRequest,
  );
  const posted = vi
    .mocked(world.deps.broker.postToWebview)
    .mock.calls.map(([message]) => message as Posted)
    .filter((message) => (message as Posted & { correlationId?: string }).correlationId === id);
  return (of) => posted.filter((message) => message.type === of);
}

/** The replay of the checkpoint, as a request names it. */
const replayOf = (
  choices: Partial<CheckpointReplayChoices> = {},
): { organizationId: string; checkpointId: string; choices: CheckpointReplayChoices } => ({
  organizationId: SOURCE_ORG_ID,
  checkpointId: CHECKPOINT_ID,
  choices: { ...CHOICES, ...choices },
});

/** The replay's entries in the audit trail. */
function trail(world: World, action = 'checkpoint_replay') {
  return new AuditTrailStore(world.configStore).list().entries.filter((e) => e.action === action);
}

/** The files of the replays of the checkpoint, by name. */
function replayFiles(world: World): string[] {
  const folder = world.replays.folderOf(SOURCE_ORG_ID, CHECKPOINT_ID);
  return existsSync(folder.dir) ? readdirSync(folder.dir).sort() : [];
}

/** The account and contact rows the other org holds. */
function held(world: World): { accounts: number; contacts: number } {
  return {
    accounts: world.target.org.all('Account').length,
    contacts: world.target.org.all('Contact').length,
  };
}

/** When the replay's last load wrote its last record, as its mapping keeps it. */
async function loadedAtOf(world: World): Promise<string> {
  const folder = world.replays.folderOf(SOURCE_ORG_ID, CHECKPOINT_ID);
  const [load] = await world.replays.mappingStoreOf(folder, TARGET_ORG_ID).recordedLoads();
  if (!load) throw new Error('No replay recorded');
  return load.endedAt;
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  writes.target = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('frozen:load:preview of a checkpoint replayed', () => {
  it('writes nothing, and says what the replay would create, give the user who replays, and take of the storage', async () => {
    const world = await worldOf();

    const answers = await send(world, 'frozen:load:preview', { replay: replayOf() });

    expect(answers('frozen:load:preview:error').map((error) => error.payload.message)).toEqual([]);
    const [response] = answers('frozen:load:preview:response');
    const plan = response.payload.plan as FrozenLoadPlanInfo;
    const replay = response.payload.replay as FrozenReplayInfo;
    expect(plan.perObject.map((o) => [o.objectApiName, o.toInsert])).toEqual([
      ['Account', 2],
      ['Contact', 4],
    ]);
    expect(replay.checkpoint).toMatchObject({ checkpointId: CHECKPOINT_ID, annex: true });
    expect(replay.target).toEqual({ organizationId: TARGET_ORG_ID, name: 'TARGET' });
    expect(replay.summary.records).toMatchObject({ toCreate: 6, linkedById: 0, linkedByKey: 0 });
    expect(replay.summary.owners).toMatchObject({ kept: 0, toRunningUser: 6 });
    expect(replay.storage).toMatchObject({ remainingMB: 180, maxMB: 200 });
    // The file left is named, never by the id of a record of the checkpoint's org.
    expect(replay.filesLeft).toEqual([
      { objectApiName: 'ContentDocument', name: 'Signed contract' },
    ]);
    expect(replay.storage?.refusal).toBeUndefined();
    // Nothing written, nothing recorded, no folder made.
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    expect(trail(world)).toEqual([]);
    expect(replayFiles(world)).toEqual([]);
  });

  it('refuses the checkpoint’s own org before reading anything of it but which org it is', async () => {
    const world = await worldOf({ target: { organizationId: SOURCE_ORG_ID } });

    const answers = await send(world, 'frozen:load:preview', { replay: replayOf() });

    const [error] = answers('frozen:load:preview:error');
    expect(error.payload.code).toBe('REPLAY_SAME_ORG');
    expect(String(error.payload.message)).toContain('rewind');
    expect(world.asked).toEqual(['SELECT Id FROM Organization']);
    expect(world.described).toEqual([]);
    expect(answers('frozen:load:preview:response')).toEqual([]);
  });

  it('refuses a production org before connecting to it, whatever name the request says was typed', async () => {
    const world = await worldOf({ orgType: 'Production' });

    for (const replay of [replayOf(), { ...replayOf(), confirmStaging: 'TARGET' }]) {
      const answers = await send(world, 'frozen:load:preview', { replay });

      expect(answers('frozen:load:preview:error')[0].payload.code).toBe('GUARD_REFUSED');
    }
    expect(getJsforceConnection).not.toHaveBeenCalled();
  });

  it('simulates a replay into a sandbox marked Staging, which writes nothing, without its name typed', async () => {
    const world = await worldOf({ orgType: 'Sandbox', staging: true });

    const answers = await send(world, 'frozen:load:preview', { replay: replayOf() });

    expect(answers('frozen:load:preview:error').map((error) => error.payload.message)).toEqual([]);
    const [response] = answers('frozen:load:preview:response');
    expect((response.payload.replay as FrozenReplayInfo).summary.records.toCreate).toBe(6);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    expect(trail(world)).toEqual([]);
  });

  it('counts the requests its reads of the other org took in the requests its replay would take', async () => {
    const world = await worldOf();

    const answers = await send(world, 'frozen:load:preview', { replay: replayOf() });

    const [response] = answers('frozen:load:preview:response');
    const plan = response.payload.plan as FrozenLoadPlanInfo;
    const replay = response.payload.replay as FrozenReplayInfo;
    expect(replay.requests).toBeGreaterThan(0);
    // The load's own, as a Frozen load of the same records counts them, and the replay's reads.
    const own = loadRequestsEstimate({
      inserts: [
        { objectApiName: 'Account', rows: 2 },
        { objectApiName: 'Contact', rows: 4 },
      ],
      threshold: DEFAULT_ROBUSTNESS_CONFIG.bulk.threshold,
      automationRead: NOTHING_RUNS.requests,
    });
    expect(plan.apiRequests?.estimate).toBe(own + replay.requests);
  });

  it('refuses a sandbox’s checkpoint SandForge 1.80 took, which does not say its license, unless masked or declared to hold no real data', async () => {
    const world = await worldOf({ before181: true });

    const refused = await send(world, 'frozen:load:preview', { replay: replayOf() });
    expect(refused('frozen:load:preview:error')[0].payload.code).toBe('REPLAY_COPY_UNKNOWN');

    const declared = await send(world, 'frozen:load', { replay: replayOf({ noRealData: true }) });
    expect(declared('frozen:load:error').map((error) => error.payload.message)).toEqual([]);
    const replay = declared('frozen:load:response')[0].payload.replay as FrozenReplayInfo;
    expect(replay.checkpoint.annex).toBe(false);
    expect(replay.summary.degraded).toEqual([
      'recordTypes',
      'users',
      'queues',
      'standardPricebook',
    ]);
    // The declaration lifted the refusal on the person's word alone: kept.
    expect(trail(world)[0]).toMatchObject({
      outcome: 'success',
      details: { replaySource: 'unknown', replayNoRealDataDeclared: true, replayMasked: false },
    });
  });

  it('masks what the other org classifies, read there for a checkpoint that keeps no classification, and says where it read it', async () => {
    const world = await worldOf();
    world.classified = { Account: ['Name'] };

    const answers = await send(world, 'frozen:load:preview', { replay: replayOf({ mask: true }) });

    const replay = answers('frozen:load:preview:response')[0].payload.replay as FrozenReplayInfo;
    expect(world.toolingAsked.filter((soql) => /FieldDefinition/.test(soql))).toEqual([
      expect.stringContaining(
        "FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName IN ('Account', 'Contact')",
      ),
    ]);
    expect(replay.summary.masked).toMatchObject({
      classified: ['Account.Name'],
      classification: { checkpoint: [], target: ['Account', 'Contact'], detectorOnly: [] },
    });
    expect(replay.summary.masked.fields).toContain('Account.Name');
  });

  it('asks the other org no classification of a replay that does not mask', async () => {
    const world = await worldOf();
    world.classified = { Account: ['Name'] };

    await send(world, 'frozen:load:preview', { replay: replayOf() });

    expect(world.toolingAsked.filter((soql) => /FieldDefinition/.test(soql))).toEqual([]);
  });

  it('says the refusal a replay would meet past the storage the other org has left, with the way to replay fewer objects', async () => {
    const world = await worldOf();
    const tight = { ...LIMITS, DataStorageMB: { Max: 5, Remaining: 0 } };
    const connect = vi.mocked(getJsforceConnection).getMockImplementation();
    vi.mocked(getJsforceConnection).mockImplementation(async (...args) => {
      const conn = (await connect?.(...args)) as unknown as ReturnType<typeof connectionOf>;
      return {
        ...conn,
        request: async (request: { method: string; url: string }) =>
          /\/limits\/?$/.test(request.url) ? tight : conn.request(request),
      } as never;
    });

    const answers = await send(world, 'frozen:load:preview', { replay: replayOf() });

    const replay = answers('frozen:load:preview:response')[0].payload.replay as FrozenReplayInfo;
    expect(replay.storage?.refusal?.code).toBe('FROZEN_STORAGE_EXCEEDED');
    expect(replay.storage?.refusal?.message).toContain('--objects A,B');
    expect(replay.storage?.refusal?.message).not.toContain('dataset');
  });
});

describe('a checkpoint replayed that DataOps masked or erased its org after', () => {
  const REFUSED = 'REWIND_PREDATES_ERASURE';
  /** What DataOps did in the checkpoint's org once it was taken. */
  const since = async (world: World, ...changes: DataChange[]) => {
    for (const change of changes) {
      await markDataChange(SOURCE_ORG_ID, change, {
        root: join(world.dir, 'checkpoints'),
        now: new Date(Date.now() + 60_000),
      });
    }
  };
  const MASKED: DataChange = { kind: 'masked', fields: ['Contact.Email', 'Contact.Title'] };
  const ERASED: DataChange = { kind: 'erased', objects: ['Contact'] };

  it('is refused before its first write under the code of a rewind, naming the fields, and recorded stopped', async () => {
    const world = await worldOf();
    await since(world, MASKED);

    const answers = await send(world, 'frozen:load', { replay: replayOf(), maxRecords: 6 });

    const [error] = answers('frozen:load:error');
    expect(error.payload.code).toBe(REFUSED);
    expect(String(error.payload.message)).toMatch(/^DataOps masked Contact\.Email in /);
    expect(String(error.payload.message)).toContain('give --accept-unmask to sandforge');
    expect(String(error.payload.message)).not.toContain('person.1@example.com');
    expect(error.payload.params).toEqual({
      target: 'TARGET',
      fields: 'Contact.Email',
      masks: 1,
      leaveOut: 'Contact',
    });
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    expect(trail(world)).toMatchObject([{ outcome: 'stopped', module: 'checkpoint' }]);
  });

  it('names a field its owner stopped comparing too: a replay writes it as the checkpoint holds it', async () => {
    const world = await worldOf();
    const read = await world.store.read(CHECKPOINT_ID);
    if (!read?.checkpoint) throw new Error('no checkpoint');
    await world.store.write({ ...read.checkpoint, ignoredFields: ['Contact.Email'] });
    await since(world, MASKED);

    const answers = await send(world, 'frozen:load', { replay: replayOf(), maxRecords: 6 });

    const [error] = answers('frozen:load:error');
    expect(error.payload.code).toBe(REFUSED);
    expect(error.payload.params).toMatchObject({ fields: 'Contact.Email' });
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('says it in its preview, with the refusal its load would meet, and none once each is accepted', async () => {
    const world = await worldOf();
    await since(world, MASKED, ERASED);
    const previewed = async (accepted: object) => {
      const answers = await send(world, 'frozen:load:preview', {
        replay: { ...replayOf(), ...accepted },
      });
      const [response] = answers('frozen:load:preview:response');
      return (response.payload.replay as FrozenReplayInfo).changedSince;
    };

    const refused = await previewed({});
    expect(refused?.maskedSince?.fields).toEqual(['Contact.Email']);
    expect(refused?.erasedSince?.objects).toEqual(['Contact']);
    expect(refused?.refusal?.code).toBe(REFUSED);
    expect((await previewed({ acceptUnmask: true }))?.refusal?.message).toContain(
      'give --accept-erased to sandforge',
    );
    expect(await previewed({ acceptUnmask: true, acceptErased: true })).toMatchObject({
      maskedSince: { givenBack: true },
      erasedSince: { objects: ['Contact'] },
    });
    expect((await previewed({ acceptUnmask: true, acceptErased: true }))?.refusal).toBeUndefined();
  });

  it('writes once accepted, its report and the audit trail saying so, and is verified and removed as ever', async () => {
    const world = await worldOf();
    await since(world, MASKED, ERASED);

    const answers = await send(world, 'frozen:load', {
      replay: { ...replayOf(), acceptUnmask: true, acceptErased: true },
      maxRecords: 6,
    });

    expect(answers('frozen:load:error').map((error) => error.payload.message)).toEqual([]);
    const [response] = answers('frozen:load:response');
    expect((response.payload.replay as FrozenReplayInfo).changedSince?.maskedSince).toMatchObject({
      fields: ['Contact.Email'],
      givenBack: true,
    });
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
    expect(trail(world)).toMatchObject([
      { outcome: 'success', details: { replayUnmaskAccepted: true, replayErasedAccepted: true } },
    ]);
    const ref = { organizationId: SOURCE_ORG_ID, checkpointId: CHECKPOINT_ID };
    const verified = await send(world, 'frozen:verify', { replay: ref });
    expect(verified('frozen:verify:error').map((error) => error.payload.message)).toEqual([]);
    const removed = await send(world, 'frozen:remove', {
      loadedAt: await loadedAtOf(world),
      replay: ref,
    });
    expect(removed('frozen:remove:error').map((error) => error.payload.message)).toEqual([]);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('is refused for a masking ended after the simulation the page read, and goes on the next one', async () => {
    const world = await worldOf();
    await since(world, MASKED);
    const simulated = async () => {
      const answers = await send(world, 'frozen:load:preview', { replay: replayOf() });
      const [response] = answers('frozen:load:preview:response');
      return (response.payload.replay as FrozenReplayInfo).changedSince?.maskedSince?.at;
    };
    const replay = (maskedShownAt: string | undefined) =>
      send(world, 'frozen:load', {
        replay: { ...replayOf(), acceptUnmask: true, maskedShownAt },
        maxRecords: 6,
      });
    const first = await simulated();
    await markDataChange(
      SOURCE_ORG_ID,
      { kind: 'masked', fields: ['Contact.LastName'] },
      { root: join(world.dir, 'checkpoints'), now: new Date(Date.now() + 120_000) },
    );

    const [error] = (await replay(first))('frozen:load:error');

    expect(error.payload.code).toBe(REFUSED);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    const answers = await replay(await simulated());
    expect(answers('frozen:load:error').map(({ payload }) => payload.message)).toEqual([]);
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
  });

  it('is refused when it goes again over an earlier one, of an org DataOps erased a person from in between', async () => {
    const world = await worldOf();
    const first = await send(world, 'frozen:load', { replay: replayOf(), maxRecords: 6 });
    expect(first('frozen:load:error').map((error) => error.payload.message)).toEqual([]);
    await markDataChange(TARGET_ORG_ID, ERASED, { root: join(world.dir, 'checkpoints') });

    const again = { replay: replayOf(), maxRecords: 6, reload: true };
    const answers = await send(world, 'frozen:load', again);

    const [error] = answers('frozen:load:error');
    expect(error.payload.code).toBe(REFUSED);
    expect(String(error.payload.message)).toMatch(
      /^DataOps erased a person's records from TARGET \(Contact\) /,
    );
    // The records of the first are as it left them: nothing was removed for the second either.
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
  });

  it('asks nothing of the sandbox its org became, refreshed then masked while the registry still names it by the Organization Id it had', async () => {
    const world = await worldOf({ orgType: 'Sandbox' });
    // The registry as a refresh leaves it: the entry keeps the Organization Id
    // it was connected with, and the panel notes the one the org answers now.
    vi.mocked(world.deps.orgManager.getOrg).mockReturnValue({
      id: REGISTERED,
      orgType: 'Sandbox',
      alias: 'TARGET',
      username: 'replayer@example.com.uat',
      orgId: SOURCE_ORG_ID,
      instanceUrl: 'https://example-target.sandbox.my.salesforce.com',
    } as never);
    world.deps.sandboxRefreshes = {
      organizationIdOf: () => TARGET_ORG_ID,
      refreshesOf: () => [],
    } as unknown as HandlerDeps['sandboxRefreshes'];
    const masking = (change: DataChange, minutes: number) =>
      keepDataChange(
        dataChangeOrgOfRegistry(world.deps, REGISTERED),
        change,
        () => undefined,
        'dataops:anonymize',
        (id, kept) =>
          markDataChange(id, kept, {
            root: join(world.dir, 'checkpoints'),
            now: new Date(Date.now() + minutes * 60_000),
          }),
      );
    await masking(MASKED, 60);

    const answers = await send(world, 'frozen:load', { replay: replayOf(), maxRecords: 6 });

    expect(answers('frozen:load:error').map((error) => error.payload.message)).toEqual([]);
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
  });

  it('is refused all the same when that sandbox was masked before its refresh', async () => {
    const world = await worldOf({ orgType: 'Sandbox' });
    vi.mocked(world.deps.orgManager.getOrg).mockReturnValue({
      id: REGISTERED,
      orgType: 'Sandbox',
      alias: 'TARGET',
      username: 'replayer@example.com.uat',
      orgId: SOURCE_ORG_ID,
      instanceUrl: 'https://example-target.sandbox.my.salesforce.com',
    } as never);
    await since(world, MASKED);

    const answers = await send(world, 'frozen:load', { replay: replayOf(), maxRecords: 6 });

    expect(answers('frozen:load:error')[0].payload.code).toBe(REFUSED);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('goes without the masked fields by the ways its refusal names: masked, or their object left out', async () => {
    const world = await worldOf();
    await since(world, MASKED);
    const refused = await send(world, 'frozen:load', { replay: replayOf(), maxRecords: 6 });
    const message = String(refused('frozen:load:error')[0].payload.message);
    expect(message).toContain('or replay it masked (--mask)');
    expect(message).toContain('or leave Contact out (--exclude-object Contact)');

    for (const choices of [{ mask: true }, { excluded: ['Contact'] }]) {
      const answers = await send(world, 'frozen:load:preview', { replay: replayOf(choices) });
      const [response] = answers('frozen:load:preview:response');
      expect((response.payload.replay as FrozenReplayInfo).changedSince).toBeUndefined();
    }
  });
});

describe('a checkpoint replayed masked whose classification neither org gives', () => {
  /** What the other org answered of them. */
  const ANSWER = 'INSUFFICIENT_ACCESS: insufficient access rights on object id';
  /** What a refusal of the replay says of `objects`, up to its way through. */
  const refusalOf = (objects: string) =>
    'The checkpoint keeps no classification of these objects, and TARGET did not say how it ' +
    `classifies in Setup the fields of ${objects} (${ANSWER}). `;

  it('writes nothing until its objects are accepted by name, its message naming them, the access that gives it and the flag', async () => {
    const world = await worldOf();
    world.classificationRefused = ['Account', 'Contact'];
    const asked = { replay: replayOf({ mask: true }), maxRecords: 6 };

    const refused = await send(world, 'frozen:load', asked);

    const [error] = refused('frozen:load:error');
    expect(error.payload.code).toBe('CLASSIFICATION_UNREAD');
    const message = String(error.payload.message);
    expect(message).toContain(refusalOf('Account, Contact'));
    expect(message).toContain('the permission View Setup and Configuration');
    expect(message).toContain('--accept-unread-classification Account,Contact');
    expect(message).toMatch(/Nothing was written\.$/);
    expect(error.payload.params).toEqual({ target: 'TARGET', objects: 'Account, Contact' });
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    expect(trail(world)).toMatchObject([{ outcome: 'stopped', module: 'checkpoint' }]);

    // Naming one of the two accepts that one alone.
    const part = await send(world, 'frozen:load', {
      ...asked,
      replay: { ...asked.replay, acceptUnreadClassification: ['account'] },
    });
    expect(part('frozen:load:error')[0].payload).toMatchObject({
      code: 'CLASSIFICATION_UNREAD',
      params: { target: 'TARGET', objects: 'Contact' },
    });
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });

    const whole = await send(world, 'frozen:load', {
      ...asked,
      replay: { ...asked.replay, acceptUnreadClassification: ['account', 'Contact'] },
    });
    expect(whole('frozen:load:error').map((each) => each.payload.message)).toEqual([]);
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
    // Its report still says whose classification it went without.
    const replay = whole('frozen:load:response')[0].payload.replay as FrozenReplayInfo;
    expect(replay.summary.masked.classification?.detectorOnly).toEqual([
      { object: 'Account', reason: ANSWER },
      { object: 'Contact', reason: ANSWER },
    ]);
    expect(replay.classificationRefused).toBeUndefined();
  });

  it('takes the list its message gives, however many objects it names', async () => {
    const names = Array.from(
      { length: 301 },
      (_, i) => `Area_${String(i + 1).padStart(3, '0')}__c`,
    );
    const world = await worldOf({
      objects: names.map((objectApiName, i) => ({
        objectApiName,
        rows: [{ Id: idOf('a0A', i + 1), Name: `Area ${i + 1}` }],
      })),
    });
    const { Account } = describedFields({ personAccounts: false, multiCurrency: false });
    for (const name of names) world.target.withObject(name, Account);
    world.classificationRefused = names;
    const asked = { replay: replayOf({ mask: true }), maxRecords: names.length };

    const refused = await send(world, 'frozen:load', asked);

    const message = String(refused('frozen:load:error')[0].payload.message);
    const [, list] = /--accept-unread-classification (\S+)\. Nothing was written\.$/.exec(message)!;
    expect(list.split(',')).toHaveLength(301);
    expect(names.flatMap((name) => world.target.org.all(name))).toEqual([]);

    const written = await send(world, 'frozen:load', {
      ...asked,
      replay: { ...asked.replay, acceptUnreadClassification: list.split(',') },
    });
    expect(written('frozen:load:error').map((each) => each.payload.message)).toEqual([]);
    expect(names.flatMap((name) => world.target.org.all(name))).toHaveLength(301);
  });

  it('says it in its preview, with the refusal its load would meet, and none once its objects are accepted', async () => {
    const world = await worldOf();
    world.classificationRefused = ['Account', 'Contact'];
    const infoOf = async (more: Record<string, unknown>) => {
      const answers = await send(world, 'frozen:load:preview', {
        replay: { ...replayOf({ mask: true }), ...more },
      });
      return answers('frozen:load:preview:response')[0].payload.replay as FrozenReplayInfo;
    };

    expect((await infoOf({})).classificationRefused).toMatchObject({
      code: 'CLASSIFICATION_UNREAD',
      message: expect.stringContaining(refusalOf('Account, Contact')),
    });
    const accepted = await infoOf({ acceptUnreadClassification: ['Account', 'Contact'] });
    expect(accepted.classificationRefused).toBeUndefined();
  });

  it('asks in the panel before its first write, once its simulation said it, and writes nothing when told no', async () => {
    const world = await worldOf();
    world.classificationRefused = ['Account', 'Contact'];
    const confirm = vi.fn(async () => false);
    Object.assign(world.deps.infraServices ?? {}, { confirmUnreadClassification: confirm });
    const asked = { replay: replayOf({ mask: true }), maxRecords: 6 };

    // Its simulation refuses nothing: the replay asks.
    const previewed = await send(world, 'frozen:load:preview', { replay: asked.replay });
    const info = previewed('frozen:load:preview:response')[0].payload.replay as FrozenReplayInfo;
    expect(info.classificationRefused).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();

    const declined = await send(world, 'frozen:load', asked);
    expect(confirm).toHaveBeenCalledExactlyOnceWith({
      act: 'replay',
      org: 'TARGET',
      unread: ['Account', 'Contact'].map((objectApiName) => ({
        objectApiName,
        message: ANSWER,
      })),
    });
    expect(declined('frozen:load:error')[0].payload.code).toBe('GUARD_DECLINED');
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });

    confirm.mockResolvedValue(true);
    const gone = await send(world, 'frozen:load', asked);
    expect(gone('frozen:load:error').map((each) => each.payload.message)).toEqual([]);
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
  });

  it('is not asked of a replay that does not mask, nor of one whose take kept the classification', async () => {
    const world = await worldOf();
    world.classificationRefused = ['Account', 'Contact'];

    const unmasked = await send(world, 'frozen:load', { replay: replayOf(), maxRecords: 6 });

    expect(unmasked('frozen:load:error').map((each) => each.payload.message)).toEqual([]);
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });

    const kept = await worldOf({ classificationKept: ['Account', 'Contact'] });
    kept.classificationRefused = ['Account', 'Contact'];
    const masked = await send(kept, 'frozen:load', {
      replay: replayOf({ mask: true }),
      maxRecords: 6,
    });
    expect(masked('frozen:load:error').map((each) => each.payload.message)).toEqual([]);
    expect(held(kept)).toEqual({ accounts: 2, contacts: 4 });
  });
});

describe('frozen:load of a checkpoint replayed', () => {
  it('writes the checkpoint’s records, keeps its files under the Organization Id the other org answered with, and says it in the audit trail as a replay', async () => {
    const world = await worldOf();
    world.configStore.set(
      'frozen:config',
      { rootObject: 'Case', axes: [], edgeCases: [] },
      'frozen',
    );

    const answers = await send(world, 'frozen:load', { replay: replayOf(), maxRecords: 6 });

    expect(answers('frozen:load:error').map((error) => error.payload.message)).toEqual([]);
    const [response] = answers('frozen:load:response');
    const report = response.payload.report as FrozenLoadReportInfo;
    expect(report.status).toBe('completed');
    expect((response.payload.replay as FrozenReplayInfo).summary.records.toCreate).toBe(6);
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
    // Every record goes to the user who replays: the other org holds none of the checkpoint's.
    expect(world.target.org.all('Account').map((row) => row.OwnerId)).toEqual([
      undefined,
      undefined,
    ]);
    expect(replayFiles(world)).toEqual([
      `counting-contract.${TARGET_ORG_ID}.json`,
      `referenceid-mapping.${TARGET_ORG_ID}.json`,
      'replay.json',
    ]);
    const [entry] = trail(world);
    expect(entry).toMatchObject({
      module: 'checkpoint',
      outcome: 'success',
      orgId: REGISTERED,
      details: {
        replayCheckpoint: CHECKPOINT_ID,
        replaySource: 'developerSandbox',
        replayMasked: false,
        replayContactPoints: 'neutralized',
      },
    });
    expect(trail(world, 'frozen_load')).toEqual([]);
    // The project's configuration and its last loads are the project's.
    expect(world.configStore.get('frozen:config')).toEqual({
      rootObject: 'Case',
      axes: [],
      edgeCases: [],
    });
    expect(world.configStore.get('frozen:lastRuns')).toBeUndefined();
    expect(world.configStore.get('frozen:lastRun')).toBeUndefined();
    // The verification chained after it counts what it wrote, against its own contract.
    const [verified] = answers('frozen:verify:result');
    expect((verified.payload.verdict as { status: string }).status).toBe('passed');
  });

  it('holds an address it makes up to the length the other org gives the field', async () => {
    // The describe's length was not handed on: an address was made up to the
    // 80 characters every email field takes, past what this one takes, and
    // the org refused the contact.
    const objects = accountsAndContacts().map((object) => ({
      ...object,
      rows: object.rows.map((row, n) =>
        object.objectApiName === 'Contact'
          ? { ...row, Email: `someone.with.a.longer.address.${n}@example.com` }
          : row,
      ),
    }));
    const world = await worldOf({ objects });
    const describeOf = world.target.describeOf.bind(world.target);
    vi.spyOn(world.target, 'describeOf').mockImplementation((objectApiName) => {
      const own = describeOf(objectApiName);
      return {
        ...own,
        fields: own.fields.map((field) =>
          field.name === 'Email' ? { ...field, length: 40 } : field,
        ),
      };
    });

    await send(world, 'frozen:load', { replay: replayOf(), maxRecords: 6 });

    const emails = world.target.org.all('Contact').map((row) => String(row.Email));
    expect(emails).toHaveLength(4);
    for (const email of emails) {
      expect(email).toMatch(/@.+\.invalid$/);
      expect(email.length).toBeLessThanOrEqual(40);
    }
  });

  it('writes a record without the picklist value the other org’s list lacks, or with the first of the list where the field is required, and its preview and report count them by field', async () => {
    // The other org refuses a record that carries one, and its contacts with it.
    const fields = describedFields({ personAccounts: true, multiCurrency: false });
    const list = (name: string, nillable: boolean) => ({
      name,
      type: 'picklist',
      createable: true,
      nillable,
      defaultedOnCreate: false,
      restrictedPicklist: true,
      picklistValues: [
        { value: 'Listed', active: true },
        { value: 'Retired', active: false },
      ],
    });
    fields.Account = [...(fields.Account ?? []), list('Tier__c', true), list('Level__c', false)];
    const world = await worldOf({
      target: { fields },
      objects: accountsAndContacts().map((object) =>
        object.objectApiName === 'Account'
          ? {
              ...object,
              rows: object.rows.map((row, n) => ({
                ...row,
                Tier__c: n === 0 ? 'Of the source alone' : 'Listed',
                Level__c: n === 0 ? 'Listed' : 'Retired',
              })),
            }
          : object,
      ),
    });
    const said = [
      { objectApiName: 'Account', field: 'Tier__c', scope: 'global', records: 1 },
      {
        objectApiName: 'Account',
        field: 'Level__c',
        scope: 'global',
        records: 1,
        replacedWith: 'Listed',
      },
    ];

    const previewed = await send(world, 'frozen:load:preview', { replay: replayOf() });
    const [preview] = previewed('frozen:load:preview:response');
    expect((preview.payload.plan as FrozenLoadPlanInfo).picklistValuesRewritten).toEqual(said);

    const answers = await send(world, 'frozen:load', { replay: replayOf(), maxRecords: 6 });

    const [response] = answers('frozen:load:response');
    const report = response.payload.report as FrozenLoadReportInfo;
    expect(report.status).toBe('completed');
    expect(picklistValuesRewritten(report.alignment.adjustments)).toEqual(said);
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
    expect(
      world.target.org.all('Account').map((row) => [row.Tier__c || undefined, row.Level__c]),
    ).toEqual([
      [undefined, 'Listed'],
      ['Listed', 'Listed'],
    ]);
  });

  it('writes nothing past the count its preview gave, and records the replay stopped', async () => {
    const world = await worldOf();

    const answers = await send(world, 'frozen:load', { replay: replayOf(), maxRecords: 5 });

    expect(answers('frozen:load:error')[0].payload.code).toBe('MAX_RECORDS');
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    expect(trail(world)).toMatchObject([{ outcome: 'stopped', module: 'checkpoint' }]);
  });

  it('asks the checkpoint it takes first as a replay’s, in its preview and before its first write, never as a Frozen load’s', async () => {
    const world = await worldOf();
    const asked: string[] = [];
    world.handler.setBeforeRunCheckpoints({
      scope: vi.fn(async (ask: BeforeRunAsk) => {
        asked.push(ask.module);
        throw new Error('The take is not set up in this test');
      }),
      take: vi.fn(),
      settle: vi.fn(),
    } as unknown as BeforeRunCheckpoints);

    await send(world, 'frozen:load:preview', { replay: replayOf(), checkpointFirst: {} });
    const answers = await send(world, 'frozen:load', {
      replay: replayOf(),
      maxRecords: 6,
      checkpointFirst: {},
    });

    // Its name and its chip in the list say what wrote: "Before checkpoint replay".
    expect(asked).toEqual(['replay', 'replay']);
    expect(answers('frozen:load:error')).toHaveLength(1);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('refuses a replay into a sandbox marked Staging whose request does not carry its name as typed, before connecting to it, and records it stopped', async () => {
    const world = await worldOf({ orgType: 'Sandbox', staging: true });

    for (const confirmed of [{}, { confirmStaging: 'OTHER' }, { confirmStaging: 'target' }]) {
      const answers = await send(world, 'frozen:load', {
        replay: { ...replayOf(), ...confirmed },
        maxRecords: 6,
      });

      const [error] = answers('frozen:load:error');
      expect(error.payload.code).toBe('REPLAY_STAGING_UNCONFIRMED');
      expect(String(error.payload.message)).toContain(
        'TARGET is a sandbox marked Staging, which may hold real data: a replay goes into it ' +
          'once its name is typed to confirm it. Nothing was read or written.',
      );
      expect(error.payload.params).toEqual({ target: 'TARGET' });
    }
    expect(getJsforceConnection).not.toHaveBeenCalled();
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    expect(trail(world).map((entry) => entry.details?.code)).toEqual([
      'REPLAY_STAGING_UNCONFIRMED',
      'REPLAY_STAGING_UNCONFIRMED',
      'REPLAY_STAGING_UNCONFIRMED',
    ]);
  });

  it('replays into a sandbox marked Staging once its request carries the name typed to confirm it, and the audit trail says so', async () => {
    const world = await worldOf({ orgType: 'Sandbox', staging: true });

    const answers = await send(world, 'frozen:load', {
      replay: { ...replayOf(), confirmStaging: 'TARGET' },
      maxRecords: 6,
    });

    expect(answers('frozen:load:error').map((error) => error.payload.message)).toEqual([]);
    const [response] = answers('frozen:load:response');
    expect((response.payload.report as FrozenLoadReportInfo).status).toBe('completed');
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
    expect(trail(world)).toMatchObject([
      {
        module: 'checkpoint',
        outcome: 'success',
        details: { replayCheckpoint: CHECKPOINT_ID, replayIntoStaging: true },
      },
    ]);
    // What it wrote is verified and taken back as from any other org.
    const [verified] = answers('frozen:verify:result');
    expect((verified.payload.verdict as { status: string }).status).toBe('passed');
    const removed = await send(world, 'frozen:remove', {
      loadedAt: await loadedAtOf(world),
      replay: { organizationId: SOURCE_ORG_ID, checkpointId: CHECKPOINT_ID },
    });
    expect(removed('frozen:remove:error').map((error) => error.payload.message)).toEqual([]);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('hears its Cancel between two of the records it anonymizes: it reads no further, writes nothing and ends cancelled', async () => {
    const accounts = Array.from({ length: 200 }, (_, i) => ({
      Id: idOf('001', i + 1),
      Name: `SFENV replay ${i + 1}`,
      Description: `${LONG} : écrire à personne${i + 1}@example.com avant la visite.`,
      OwnerId: OWNER,
    }));
    const world = await worldOf({
      objects: [{ objectApiName: 'Account', rows: accounts }],
      classificationKept: ['Account'],
    });
    const registry = new BackgroundOperationRegistry();
    world.handler.setRegistry(registry);
    startReading(10, () => {
      for (const { operationId } of registry.getActiveOperations()) registry.abort(operationId);
    });

    const answers = await send(world, 'frozen:load', {
      replay: replayOf({ mask: true, anonymizationMode: 'everything' }),
    });

    expect(textsRead()).toBeGreaterThanOrEqual(10);
    expect(textsRead()).toBeLessThan(accounts.length / 2);
    expect(answers('frozen:load:error')[0].payload).toMatchObject({
      code: 'LOAD_CANCELLED',
      written: 0,
    });
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    expect(replayFiles(world)).toEqual([]);
    expect(trail(world)[0]).toMatchObject({
      outcome: 'stopped',
      details: { code: 'LOAD_CANCELLED' },
    });
  });

  it('refuses the checkpoint’s own org, writes nothing, and records the replay stopped under its code', async () => {
    const world = await worldOf({ target: { organizationId: SOURCE_ORG_ID } });

    const answers = await send(world, 'frozen:load', { replay: replayOf() });

    expect(answers('frozen:load:error')[0].payload.code).toBe('REPLAY_SAME_ORG');
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    expect(trail(world)).toMatchObject([
      { outcome: 'stopped', module: 'checkpoint', details: { code: 'REPLAY_SAME_ORG' } },
    ]);
  });

  it('links what the other org holds under the same Id or the fields a link names from the first replay, replays again over what it created alone, and its removal leaves what it linked', async () => {
    const link: CheckpointReplayLink = { objectApiName: 'Account', fields: ['Name'] };
    const world = await worldOf();
    // A sandbox copied from the same production holds the first account
    // under its Id; the other org holds the second under its name.
    world.target.hold('Account', {
      Id: idOf('001', 1),
      Name: 'Held by Id',
      OwnerId: REPLAYING_USER,
    });
    world.target.hold('Account', {
      Id: idOf('001', 900),
      Name: 'SFENV replay 2',
      OwnerId: REPLAYING_USER,
    });

    const previewed = await send(world, 'frozen:load:preview', {
      replay: replayOf({ link: [link] }),
    });
    const preview = previewed('frozen:load:preview:response')[0].payload.replay as FrozenReplayInfo;
    expect(preview.summary.records).toMatchObject({ toCreate: 4, linkedById: 1, linkedByKey: 1 });

    const first = await send(world, 'frozen:load', { replay: replayOf({ link: [link] }) });
    expect(first('frozen:load:error').map((error) => error.payload.message)).toEqual([]);
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
    const contactsOf = (accountId: string) =>
      world.target.org.all('Contact').filter((row) => row.AccountId === accountId).length;
    expect(contactsOf(idOf('001', 1))).toBe(2);
    expect(contactsOf(idOf('001', 900))).toBe(2);

    const again = await send(world, 'frozen:load', {
      replay: replayOf({ link: [link] }),
      reload: true,
    });
    expect(again('frozen:load:error').map((error) => error.payload.message)).toEqual([]);
    expect(
      (again('frozen:load:response')[0].payload.report as FrozenLoadReportInfo).purge,
    ).toMatchObject({
      deleted: { Contact: 4 },
    });
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
    expect(world.target.org.all('Account').map((row) => row.Name)).toEqual([
      'Held by Id',
      'SFENV replay 2',
    ]);

    const removed = await send(world, 'frozen:remove', {
      loadedAt: await loadedAtOf(world),
      replay: { organizationId: SOURCE_ORG_ID, checkpointId: CHECKPOINT_ID },
    });
    expect(removed('frozen:remove:error').map((error) => error.payload.message)).toEqual([]);
    expect(held(world)).toEqual({ accounts: 2, contacts: 0 });
  });
});

describe('a replay linked by a field it writes otherwise than the checkpoint holds it', () => {
  /** The other org holds the first two accounts' contacts already, as people wrote them there. */
  async function worldHoldingContacts(): Promise<World> {
    const world = await worldOf();
    for (const n of [1, 2]) {
      world.target.hold('Contact', {
        Id: idOf('003', 900 + n),
        LastName: `SFENV replay ${n}`,
        Email: `person.${n}@example.com`,
        OwnerId: REPLAYING_USER,
      });
    }
    return world;
  }

  it.each([
    ['an email made unreachable', 'Email', {}],
    ['a last name masked', 'LastName', { mask: true }],
    ['an email masked, kept reachable', 'Email', { mask: true, contactPoints: 'kept' }],
    [
      'a name masked in the mode everything',
      'LastName',
      { mask: true, anonymizationMode: 'everything' },
    ],
  ] as const)(
    'links the records the other org holds with the value the checkpoint holds, never a second one: %s',
    async (_name, field, choices) => {
      const world = await worldHoldingContacts();
      const replay = replayOf({
        link: [{ objectApiName: 'Contact', fields: [field] }],
        ...choices,
      });

      const previewed = await send(world, 'frozen:load:preview', { replay });
      const preview = previewed('frozen:load:preview:response')[0].payload
        .replay as FrozenReplayInfo;
      expect(preview.summary.records).toMatchObject({ toCreate: 4, linkedByKey: 2 });

      const loaded = await send(world, 'frozen:load', { replay });
      expect(loaded('frozen:load:error').map((error) => error.payload.message)).toEqual([]);
      expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
      // What it linked, it did not write over; what it made does not say who.
      const contacts = world.target.org.all('Contact');
      expect(
        contacts.filter((row) => /^person\.[12]@example\.com$/.test(String(row.Email))),
      ).toHaveLength(2);
      expect(
        contacts.filter((row) => /^person\.[34]@example\.com$/.test(String(row.Email))),
      ).toHaveLength(0);
    },
  );

  it('finds again, by the address it made unreachable, what a replay before wrote', async () => {
    const world = await worldOf();
    world.target.hold('Contact', {
      Id: idOf('003', 903),
      LastName: 'SFENV replay 3',
      Email: 'person.3@example.com.invalid',
      OwnerId: REPLAYING_USER,
    });
    const replay = replayOf({ link: [{ objectApiName: 'Contact', fields: ['Email'] }] });
    const loaded = await send(world, 'frozen:load', { replay });
    expect(loaded('frozen:load:error').map((error) => error.payload.message)).toEqual([]);
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
  });
});

describe('a replay over tasks the other org archived since', () => {
  // Salesforce archives a closed task once it is old, within the hour of its
  // creation for one written with its dates, and a plain query leaves it out.

  /** What an account's delete takes along: its tasks, as an org's describe lists them. */
  const children: ReplayTargetOptions['children'] = {
    Account: [{ childSObject: 'Task', field: 'WhatId', cascadeDelete: true }],
  };

  /** An account and two tasks under it. */
  const accountAndTasks = (): FabricatedObject[] => [
    { objectApiName: 'Account', rows: [{ Id: idOf('001', 1), Name: 'SFENV replay 1' }] },
    {
      objectApiName: 'Task',
      rows: [1, 2].map((n) => ({
        Id: idOf('00T', n),
        Subject: `SFENV call ${n}`,
        WhatId: idOf('001', 1),
      })),
    },
  ];

  const tasksOf = (world: World) => world.target.org.all('Task');

  /** The load a request answers with, or the refusal in its place. */
  async function replayed(world: World, payload: Record<string, unknown>) {
    const answers = await send(world, 'frozen:load', payload);
    expect(answers('frozen:load:error').map((error) => error.payload.message)).toEqual([]);
    return answers('frozen:load:response')[0].payload.report as FrozenLoadReportInfo;
  }

  /** The replay made, the first task it wrote archived since. */
  async function replayedThenArchived(): Promise<World> {
    const world = await worldOf({ objects: accountAndTasks(), target: { children } });
    await replayed(world, { replay: replayOf() });
    world.target.org.archive('Task', String(tasksOf(world)[0].Id));
    return world;
  }

  it('takes them back with the others as it replays again, and writes each once', async () => {
    const world = await replayedThenArchived();
    const earlier = tasksOf(world).map((task) => task.Id);

    const report = await replayed(world, { replay: replayOf(), reload: true });

    expect(report.purge.deleted).toMatchObject({ Account: 1, Task: 2 });
    expect(report.purge.failures).toEqual([]);
    expect(tasksOf(world).map((task) => task.Subject)).toEqual(['SFENV call 1', 'SFENV call 2']);
    expect(tasksOf(world).filter((task) => earlier.includes(task.Id))).toEqual([]);
  });

  it('counts as deleted those that went with their account, and not as gone before it', async () => {
    // Left out of the second replay, the tasks are purged after the account,
    // whose delete takes them along.
    const world = await replayedThenArchived();

    const report = await replayed(world, {
      replay: replayOf({ excluded: ['Task'] }),
      reload: true,
    });

    expect(report.purge.deleted).toEqual({ Account: 1, Task: 2 });
    expect(report.purge.alreadyGone ?? {}).toEqual({});
    expect(tasksOf(world)).toEqual([]);
  });

  it('links one the other org holds by the field a link names, and writes no second one', async () => {
    const world = await worldOf({ objects: accountAndTasks(), target: { children } });
    world.target.hold('Task', { Id: idOf('00T', 900), Subject: 'SFENV call 1' });
    world.target.org.archive('Task', idOf('00T', 900));

    const report = await replayed(world, {
      replay: replayOf({ link: [{ objectApiName: 'Task', fields: ['Subject'] }] }),
    });

    expect(report.perObject.find((o) => o.objectApiName === 'Task')).toMatchObject({
      inserted: 1,
      reused: 1,
    });
    expect(tasksOf(world).map((task) => task.Subject)).toEqual(['SFENV call 1', 'SFENV call 2']);
  });
});

describe('a replay of thousands of contacts with their accounts', () => {
  /**
   * `accounts` accounts and `perAccount` contacts under each, as a
   * checkpoint of an org holds them: with the direct relation of each contact
   * to its account, unless told.
   */
  function volume(accounts: number, perAccount: number, relations = true): FabricatedObject[] {
    const accountIds = Array.from({ length: accounts }, (_, n) => idOf('001', n + 1));
    const contacts = accountIds.flatMap((account, a) =>
      Array.from({ length: perAccount }, (_, c) => ({
        Id: idOf('003', a * perAccount + c + 1),
        LastName: `SFENV volume ${a * perAccount + c + 1}`,
        AccountId: account,
      })),
    );
    return [
      {
        objectApiName: 'Account',
        rows: accountIds.map((Id, n) => ({ Id, Name: `SFENV volume ${n + 1}` })),
      },
      { objectApiName: 'Contact', rows: contacts },
      ...(relations
        ? [
            {
              objectApiName: 'AccountContactRelation',
              rows: contacts.map((contact, n) => ({
                Id: idOf('07k', n + 1),
                AccountId: contact.AccountId,
                ContactId: contact.Id,
                IsDirect: true,
              })),
            },
          ]
        : []),
    ];
  }

  it('links the direct relation the other org wrote with each of 3 500 contacts, the org refusing a URL past what it holds', async () => {
    // The replay of a checkpoint of 3 468 contacts read the relations the org
    // wrote with them in one statement: refused with a 431, it stopped after
    // creating 3 900 records.
    const world = await worldOf({ objects: volume(35, 100), target: { directRelations: true } });

    const answers = await send(world, 'frozen:load', { replay: replayOf() });

    expect(answers('frozen:load:error').map((error) => error.payload.message)).toEqual([]);
    const report = answers('frozen:load:response')[0].payload.report as FrozenLoadReportInfo;
    expect(report.status).toBe('completed');
    expect(
      report.perObject.find((o) => o.objectApiName === 'AccountContactRelation'),
    ).toMatchObject({ fromFiles: 3_500, inserted: 0, reused: 3_500 });
    expect(held(world)).toEqual({ accounts: 35, contacts: 3_500 });
    expect(world.target.org.all('AccountContactRelation')).toHaveLength(3_500);
    expect(world.asked.filter((soql) => wireLength(soql) > MOST_WIRE_CHARS)).toEqual([]);
  });

  /** What an account's and a contact's deletes take along, as the org's describes list it. */
  const CASCADES: ReplayTargetOptions['children'] = {
    Account: [
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'AccountContactRelation', field: 'AccountId', cascadeDelete: true },
    ],
    Contact: [{ childSObject: 'AccountContactRelation', field: 'ContactId', cascadeDelete: true }],
  };

  it('replays again over a replay that left the contact-account relations out, its purge taking those the org wrote with the contacts', async () => {
    // Replayed without its relations, 113 accounts and 3 536 contacts: its
    // --again was refused, "113 kept for records that stay under them
    // (AccountContactRelation, Contact)", while its removal took them all.
    const world = await worldOf({
      objects: volume(2, 1_100),
      target: { directRelations: true, children: CASCADES },
    });
    const without = replayOf({ excluded: ['AccountContactRelation'] });
    const first = await send(world, 'frozen:load', { replay: without });
    expect(first('frozen:load:error').map((error) => error.payload.message)).toEqual([]);
    expect(world.target.org.all('AccountContactRelation')).toHaveLength(2_200);

    const again = await send(world, 'frozen:load:preview', { replay: without, reload: true });

    expect(again('frozen:load:preview:error').map((error) => error.payload.code)).toEqual([]);
    expect(again('frozen:load:preview:response')).toHaveLength(1);
  });

  // Once in a while the run above was refused, REPLACE_LEAVES_RECORDS, when
  // this machine's clock turned a second as the org saved the last contacts.
  // Here the org's clock is set: turning one second every 100 records it
  // dates, which the save of the contacts and their relations crosses many
  // times; or stopped, every record of the replay dated in one second.
  it.each([
    ['moving on while it saves the contacts and their relations', () => steppedClock(100)],
    ['stopped, every record dated in the same second', () => steppedClock(Infinity)],
  ])(
    'replays again over a replay that left the relations out, the org’s clock %s',
    async (_clock, clock) => {
      const world = await worldOf({
        objects: volume(2, 1_100),
        target: { directRelations: true, children: CASCADES, now: clock() },
      });
      const without = replayOf({ excluded: ['AccountContactRelation'] });
      const first = await send(world, 'frozen:load', { replay: without });
      expect(first('frozen:load:error').map((error) => error.payload.message)).toEqual([]);
      expect(world.target.org.all('AccountContactRelation')).toHaveLength(2_200);

      const again = await send(world, 'frozen:load:preview', { replay: without, reload: true });

      expect(again('frozen:load:preview:error').map((error) => error.payload.message)).toEqual([]);
      expect(again('frozen:load:preview:response')).toHaveLength(1);
    },
  );
});

describe('frozen:verify and frozen:remove of a checkpoint replayed', () => {
  it('verifies the last replay into the org with the choices it was replayed with', async () => {
    const world = await worldOf();
    await send(world, 'frozen:load', { replay: replayOf() });

    const answers = await send(world, 'frozen:verify', {
      replay: { organizationId: SOURCE_ORG_ID, checkpointId: CHECKPOINT_ID },
    });

    expect(answers('frozen:verify:error').map((error) => error.payload.message)).toEqual([]);
    const [verified] = answers('frozen:verify:result');
    expect((verified.payload.verdict as { status: string }).status).toBe('passed');
  });

  it('removes a replay from its mapping alone, its checkpoint deleted, from the command line that registers the org by its Organization Id', async () => {
    const world = await worldOf();
    await send(world, 'frozen:load', { replay: replayOf() });
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
    expect((await world.store.delete(CHECKPOINT_ID)).outcome).toBe('deleted');
    // The command line's host: the org registered by its Organization Id.
    const cli = await worldOf({ registeredAs: TARGET_ORG_ID });
    cli.handler.setReplayStores({ checkpoints: () => [world.store], replays: world.replays });
    writes.target = world.target;
    vi.mocked(getJsforceConnection).mockImplementation(async () => connectionOf(world) as never);

    const answers = await send(
      cli,
      'frozen:remove',
      {
        loadedAt: await loadedAtOf(world),
        replay: { organizationId: SOURCE_ORG_ID, checkpointId: CHECKPOINT_ID },
      },
      TARGET_ORG_ID,
    );

    expect(answers('frozen:remove:error').map((error) => error.payload.message)).toEqual([]);
    expect(answers('frozen:remove:response')[0].payload.result).toMatchObject({
      status: 'success',
    });
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    expect(trail(cli, 'cleanup_delete')[0]).toMatchObject({ module: 'checkpoint' });
  });

  it('previews the removal of a replay from its mapping, nothing written', async () => {
    const world = await worldOf();
    await send(world, 'frozen:load', { replay: replayOf() });

    const answers = await send(world, 'frozen:remove:preview', {
      loadedAt: await loadedAtOf(world),
      replay: { organizationId: SOURCE_ORG_ID, checkpointId: CHECKPOINT_ID },
    });

    expect(answers('frozen:remove:preview:error').map((error) => error.payload.message)).toEqual(
      [],
    );
    expect(answers('frozen:remove:preview:response')[0].payload.preview).toMatchObject({
      planned: 6,
      refusals: [],
    });
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
  });

  it('refuses to verify a replay never made into the org, naming the way', async () => {
    const world = await worldOf();

    const answers = await send(world, 'frozen:verify', {
      replay: { organizationId: SOURCE_ORG_ID, checkpointId: CHECKPOINT_ID },
    });

    const [error] = answers('frozen:verify:error');
    expect(error.payload.code).toBe('NO_LOAD');
    expect(String(error.payload.message)).toContain('replay it there first');
  });

  it('names a checkpoint this machine does not keep, before it writes anything', async () => {
    const world = await worldOf();

    const answers = await send(world, 'frozen:load', {
      replay: { ...replayOf(), checkpointId: 'ck-20261110-091400-ffff' },
    });

    expect(answers('frozen:load:error')[0].payload.code).toBe('CHECKPOINT_NOT_FOUND');
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });
});
