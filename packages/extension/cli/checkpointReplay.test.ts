import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Connection } from 'jsforce';
import type { ForgeTargetAutomation } from '@sandforge/shared';
import { noFieldClassified } from '../src/test/noFieldClassified.js';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', () => ({
  loadOrg: vi.fn(async (alias: string) => ({
    alias,
    username: 'replayer@example.com.uat',
    instanceUrl: 'https://example-target.scratch.my.salesforce.com',
    accessToken: 'token',
  })),
  makeConn: vi.fn(),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

/** The other org a replay writes to, through the writer the Frozen handler builds. */
const writes = vi.hoisted(() => ({ target: undefined as ReplayTargetOrg | undefined }));
vi.mock('../src/modules/frozendataset/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/frozendataset/index.js')>();
  return {
    ...actual,
    createBulkDmlWriter: () => {
      if (!writes.target) throw new Error('No target to write to');
      return writes.target.writer();
    },
  };
});

/** The module each checkpoint a command takes first is asked for: what names it in the list. */
const checkpointsFor = vi.hoisted(() => [] as string[]);
vi.mock('./beforeRunCheckpoint.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./beforeRunCheckpoint.js')>();
  return {
    ...actual,
    commandCheckpoints: (input: Parameters<typeof actual.commandCheckpoints>[0]) => {
      checkpointsFor.push(input.module);
      return actual.commandCheckpoints(input);
    },
  };
});

/** A question on the terminal, answered by a test that expects one. */
vi.mock('./prompt.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./prompt.js')>();
  return { ...actual, typed: vi.fn(actual.typed) };
});

import { loadOrg, makeConn } from './sfSession.js';
import { typed } from './prompt.js';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { noteStorageBegun, noteStorageSaid } from '../src/modules/forge/storageWritten.js';
import { TargetAutomationReader } from '../src/modules/forge/TargetAutomationReader.js';
import { FrozenDatasetHandler } from '../src/bridge/handlers/FrozenDatasetHandler.js';
import { AuditTrailStore } from '../src/modules/audit/auditTrail.js';
import { archiveKeyText } from '../src/modules/checkpoint/checkpointArchive.js';
import { markDataChange } from '../src/modules/checkpoint/dataChangeMarks.js';
import { keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { stagingRefusal, stagingWords } from '../src/modules/checkpoint/stagingQuestion.js';
import { fileConfigStore } from './fileConfigStore.js';
import { main, parseArgs } from './sandforge-checkpoint.js';
import {
  REPLAY_AUDIT_FILE,
  replayFileCommandOf,
  replayFlagsOf,
  replayRefusalOf,
  replayWords,
  replayMaskingLines,
} from './checkpointReplay.js';
import { stagingHeard } from './env/envStaging.js';
import { readReplayDryRun, readReplayPreview, replayDryRunCount } from './env/kinds/replay.js';
import { commandOf, typedWord } from './invocation.js';
import {
  keepReplayValues,
  replayConfigWords,
  replayValuesFlags,
  type ReplayValues,
} from './mcpReplayValues.js';
import { runsDirOf, stampedId, summaryPathOf } from './mcpRuns.js';
import {
  FrozenDatasetLoader,
  loadRecordsRefusal,
} from '../src/modules/frozendataset/FrozenDatasetLoader.js';
import { RELOAD_WAYS_OUT } from '../src/modules/frozendataset/undeletableHold.js';
import { changedAsItWrote } from '../src/core/engine/changedAsItWrote.js';
import { answeringDeliverability } from '../src/test/deliverabilityOrg.js';
import { HIDDEN_FLOW_LABEL, readHiddenFlowOn } from '../src/test/hiddenFlowOrg.js';
import {
  REPLAYING_USER,
  SOURCE_ORG_ID,
  TARGET_ORG_ID,
  describedFields,
  idOf,
  type ReplayField,
  type ReplayTargetOrg,
} from '../src/test/replayOrgs.js';
import {
  replayCheckpointSpec,
  replayWorld,
  type ReplayWorld,
  type ReplayWorldOptions,
} from './testing/replayWorld.js';

/*
 * `sandforge checkpoint replay` and `replays`, run whole: the command line
 * parsed, the checkpoint found in the store of the test's folder, the other
 * org reached through the `sf` session and jsforce, both stood in for by an
 * org that reads and refuses as one does (`replayOrgs.ts`), and the replay
 * made by the Frozen handler and its loader, as the editor's page makes it.
 * The checkpoint's own org is never reached: nothing stands in for it.
 */

const argv = (...args: string[]): string[] => ['node', 'sandforge-checkpoint.ts', ...args];

/**
 * The words of a line as a shell reads them: a word in single quotes, as a
 * POSIX shell gives it, or in double quotes, as a line printed on Windows
 * gives it, kept whole, without them. A path of Windows comes quoted, for its
 * backslashes.
 */
const wordsOf = (line: string): string[] =>
  [...line.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map(
    (word) => word[1] ?? word[2] ?? word[3] ?? '',
  );

/** Run `check` as if on `platform`, the one a printed line is quoted for. */
function onPlatform(platform: NodeJS.Platform, check: () => void): void {
  const real = process.platform;
  Object.defineProperty(process, 'platform', { value: platform });
  try {
    check();
  } finally {
    Object.defineProperty(process, 'platform', { value: real });
  }
}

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

/** What the other org has left today. */
const LIMITS = {
  DataStorageMB: { Max: 200, Remaining: 180 },
  DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
  DailyBulkApiBatches: { Max: 15_000, Remaining: 15_000 },
};

/** Whether the other org delivers what its automation sends, where a test says so: it withholds it otherwise. */
let deliversEmails = false;

/** The data storage the other org has left, where a test gives it less than {@link LIMITS}. */
let storageLeft: { Max: number; Remaining: number } | undefined;

/** Whether the other org refuses to say how it classifies its fields, where a test says so. */
let refusesClassification = false;

/** A page of rows, as jsforce answers a query. */
const page = (records: Array<Record<string, unknown>>) => ({
  done: true,
  totalSize: records.length,
  records,
});

/**
 * The other org as jsforce shows it: a sandbox by its `Organization` record,
 * its records read and written through the memory org, its describes as the
 * replay's fixture gives them, and what it has left today.
 */
function connectionOf(target: ReplayTargetOrg) {
  const org = target.org;
  return {
    get version() {
      return org.version;
    },
    request: async (request: { method: string; url: string }) => {
      if (/\/limits\/?$/.test(request.url)) {
        return { ...LIMITS, ...(storageLeft ? { DataStorageMB: storageLeft } : {}) };
      }
      return deliversEmails
        ? answeringDeliverability('all', (other) => org.request(other as typeof request)).request(
            request,
          )
        : org.request(request);
    },
    query: async (soql: string, options?: { scanAll?: boolean }) => {
      if (/\bFROM Organization\b/.test(soql)) {
        return page([{ Id: target.organizationId, IsSandbox: true }]);
      }
      return org.query(soql, options);
    },
    queryMore: (url: string) => org.queryMore(url),
    describe: async (objectApiName: string) => {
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
      query: async (soql: string) => {
        if (refusesClassification && /\bFROM FieldDefinition\b/.test(soql)) {
          throw Object.assign(new Error('insufficient access rights on object id'), {
            errorCode: 'INSUFFICIENT_ACCESS',
          });
        }
        return noFieldClassified(soql);
      },
      queryMore: async () => page([]),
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

const worlds: ReplayWorld[] = [];
let stdout: string;
let stderr: string;
let exited: number | undefined;

/** The world of a test: its folder named by SANDFORGE_JOURNAL_DIR, the other org reached. */
async function made(options: ReplayWorldOptions = {}): Promise<ReplayWorld> {
  const world = await replayWorld(options);
  worlds.push(world);
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', world.dir);
  writes.target = world.target;
  const conn = connectionOf(world.target);
  vi.mocked(makeConn).mockReturnValue(conn as unknown as Connection);
  vi.mocked(getJsforceConnection).mockImplementation(async () => conn as never);
  return world;
}

/** Run the command line to its end: what it printed, and how it exited. */
async function run(world: ReplayWorld, ...args: string[]): Promise<number> {
  stdout = '';
  stderr = '';
  exited = undefined;
  process.exitCode = undefined;
  try {
    await main(argv(...args), { locksDir: world.locksDir });
  } catch (err: unknown) {
    if (!(err instanceof Error) || !err.message.startsWith('exit ')) throw err;
  }
  return exited ?? Number(process.exitCode ?? 0);
}

/** The accounts and contacts the other org holds. */
function held(world: ReplayWorld): { accounts: number; contacts: number } {
  return {
    accounts: world.target.org.all('Account').length,
    contacts: world.target.org.all('Contact').length,
  };
}

/** The files of the checkpoint's replays, by name. */
function replayFiles(world: ReplayWorld): string[] {
  const folder = world.replays.folderOf(SOURCE_ORG_ID, world.checkpoint.checkpointId);
  return existsSync(folder.dir) ? readdirSync(folder.dir).sort() : [];
}

/** The command line's own words for this checkpoint, into the other org. */
const of = (world: ReplayWorld, ...rest: string[]): string[] => [
  'replay',
  '--checkpoint',
  world.checkpoint.checkpointId,
  '--target',
  'DEV2',
  ...rest,
];

/**
 * The checkpoint as a `.sfcheckpoint` file, and its key: its field prints
 * written first, which a take writes with it and an import checks against
 * each object's, and which the fabricated checkpoint does not hold.
 */
async function exportedOf(world: ReplayWorld): Promise<{ file: string; key: Buffer }> {
  await world.store.writeFingerprints(
    world.folder,
    Object.fromEntries(
      world.checkpoint.objects.map((object) => [
        object.objectApiName,
        { digest: object.fingerprint, fields: {} },
      ]),
    ),
  );
  return world.exported();
}

/** What the other org runs where a package hides a flow that starts on its contacts. */
let hiddenFlow: ForgeTargetAutomation;

beforeAll(async () => {
  // Read by the reader itself, before each test stands in for it.
  hiddenFlow = await readHiddenFlowOn(['Contact', 'Account']);
});

beforeEach(() => {
  vi.spyOn(TargetAutomationReader.prototype, 'read').mockResolvedValue(NOTHING_RUNS);
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    stdout += String(chunk);
    return true;
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    stderr += String(chunk);
    return true;
  }) as never);
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exited = code;
    throw new Error(`exit ${String(code)}`);
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.mocked(loadOrg).mockClear();
  writes.target = undefined;
  storageLeft = undefined;
  deliversEmails = false;
  refusesClassification = false;
  process.exitCode = undefined;
  for (const world of worlds.splice(0)) world.remove();
});

describe('sandforge checkpoint replay, its line', () => {
  it('hands the words that settle a call, or a job, of a replay to its removal, and to it alone', () => {
    // The refusal of the next replay names them: read by no line of a replay,
    // the way out it gave was refused, exit 2.
    const given = [
      '--accept-unread-call',
      'Contact@2026-10-01T10:00:09.000Z',
      '--accept-unread-job',
      '750000000000001AAA',
    ];
    const line = ['replay', '--checkpoint', 'ck-20261110-091400-a1b2', '--target', 'DEV2'];

    expect(parseArgs(argv(...line, '--remove', ...given))).toMatchObject({
      replay: {
        action: 'remove',
        acceptUnreadCalls: ['Contact@2026-10-01T10:00:09.000Z'],
        acceptUnreadJobs: ['750000000000001AAA'],
      },
    });
    expect(() => parseArgs(argv(...line, ...given))).toThrow();
    expect(stderr).toContain('--accept-unread-job, --accept-unread-call goes with --remove.');
  });

  it('reads what a replay is asked, each choice with its default otherwise', () => {
    const args = parseArgs(
      argv(
        'replay',
        '--checkpoint',
        'recette prête',
        '--from',
        'DEV1',
        '--target',
        'DEV2',
        '--objects',
        'Account,Contact',
        '--objects',
        'Case',
        '--exclude-object',
        'Task',
        '--owners',
        'me',
        '--link',
        'Account=AccountNumber,Name',
        '--mask',
        '--keep-contact-points',
        '--custom-settings',
        '--no-real-data',
        '--again',
        '--mute-automation',
        '--accept-automation',
        '--accept-emails',
        '--accept-unmask',
        '--accept-erased',
        '--max-records',
        '12',
        '--yes',
      ),
    );

    expect(args).toMatchObject({
      command: 'replay',
      replay: {
        action: 'replay',
        checkpoint: 'recette prête',
        from: 'DEV1',
        target: 'DEV2',
        choices: {
          owners: 'me',
          customSettings: true,
          mask: true,
          contactPoints: 'kept',
          objects: ['Account', 'Contact', 'Case'],
          excluded: ['Task'],
          link: [{ objectApiName: 'Account', fields: ['AccountNumber', 'Name'] }],
          noRealData: true,
        },
        again: true,
        muteAutomation: true,
        acceptAutomation: true,
        acceptEmails: true,
        acceptUnmask: true,
        acceptErased: true,
        maxRecords: 12,
        yes: true,
      },
    });
    expect(
      parseArgs(argv('replay', '--checkpoint', 'ck-20261110-091400-a1b2', '--target', 'DEV2')),
    ).toMatchObject({
      replay: {
        action: 'replay',
        choices: {
          owners: 'same',
          customSettings: false,
          mask: false,
          contactPoints: 'neutralized',
          objects: [],
          excluded: [],
          link: [],
        },
        again: false,
        yes: false,
      },
    });
  });

  it('masks every personal field with --anonymize-everything or SANDFORGE_ANONYMIZATION=everything, which a verification and a removal do not take', () => {
    const line = ['replay', '--checkpoint', 'ck-20261110-091400-a1b2', '--target', 'DEV2'];
    const everything = { mask: true, anonymizationMode: 'everything' };
    expect(parseArgs(argv(...line, '--anonymize-everything'))).toMatchObject({
      replay: { choices: everything },
    });
    expect(parseArgs(argv(...line))).not.toHaveProperty('replay.choices.anonymizationMode');

    vi.stubEnv('SANDFORGE_ANONYMIZATION', 'Everything');
    expect(parseArgs(argv(...line, '--dry-run'))).toMatchObject({
      replay: { choices: everything },
    });
    // A verification reads the choices its replay was made with: the variable changes none.
    expect(parseArgs(argv(...line, '--verify'))).toMatchObject({
      replay: { action: 'verify', choices: { mask: false } },
    });
    vi.unstubAllEnvs();

    stderr = '';
    try {
      parseArgs(argv(...line, '--remove', '--anonymize-everything'));
    } catch {
      // `process.exit` throws so the parse stops where it would.
    }
    expect(exited).toBe(2);
    expect(stderr).toContain('--anonymize-everything is a choice of a replay');
  });

  it('refuses a line it cannot run, exit 2, before any org is reached', () => {
    const refusedLine = (...args: string[]): string => {
      stderr = '';
      exited = undefined;
      try {
        parseArgs(argv(...args));
      } catch {
        // `process.exit` throws so the parse stops where it would.
      }
      expect(exited).toBe(2);
      return stderr;
    };

    expect(refusedLine('replay', '--target', 'DEV2')).toContain('--checkpoint');
    expect(refusedLine('replay', '--checkpoint', 'ck-20261110-091400-a1b2')).toContain('--target');
    expect(refusedLine('replay', '--checkpoint', 'recette', '--target', 'DEV2')).toContain(
      '--from',
    );
    expect(
      refusedLine(
        'replay',
        '--checkpoint',
        'ck-20261110-091400-a1b2',
        '--target',
        'DEV2',
        '--verify',
        '--remove',
      ),
    ).toContain('one of');
    expect(
      refusedLine(
        'replay',
        '--checkpoint',
        'ck-20261110-091400-a1b2',
        '--target',
        'DEV2',
        '--remove',
        '--mask',
      ),
    ).toContain('--mask');
    expect(
      refusedLine(
        'replay',
        '--checkpoint',
        'ck-20261110-091400-a1b2',
        '--target',
        'DEV2',
        '--preview',
      ),
    ).toContain('--remove');
    expect(
      refusedLine(
        'replay',
        '--checkpoint',
        'ck-20261110-091400-a1b2',
        '--target',
        'DEV2',
        '--owners',
        'all',
      ),
    ).toContain('same or me');
    expect(
      refusedLine(
        'replay',
        '--checkpoint',
        'ck-20261110-091400-a1b2',
        '--target',
        'DEV2',
        '--link',
        'Account',
      ),
    ).toContain('--link');
    // A key given where the name of its variable goes is not repeated.
    const said = refusedLine(
      'replay',
      '--file',
      'x.sfcheckpoint',
      '--key-env',
      'ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23-4567-ABCD-EFGH-IJKL-MNOP-QRST',
      '--target',
      'DEV2',
    );
    expect(said).not.toContain('ABCD-EFGH');
  });

  it('reads the users of --owner-map from its file, and refuses one that is not a map of user ids', async () => {
    const world = await made();
    const good = join(world.dir, 'owners.json');
    writeFileSync(good, JSON.stringify({ [idOf('005', 1)]: REPLAYING_USER }));
    const bad = join(world.dir, 'bad.json');
    writeFileSync(bad, JSON.stringify({ someone: 'else' }));

    expect(parseArgs(argv(...of(world, '--owner-map', good)))).toMatchObject({
      replay: { choices: { ownerMap: { [idOf('005', 1)]: REPLAYING_USER } } },
    });
    try {
      parseArgs(argv(...of(world, '--owner-map', bad)));
    } catch {
      // `process.exit` throws.
    }
    expect(exited).toBe(2);
    expect(stderr).toContain('--owner-map');
  });
});

describe('sandforge checkpoint replay --dry-run', () => {
  it('says what the replay would create in the other org, and why each record that does not go as it was, writing nothing: exit 0', async () => {
    const world = await made();

    const code = await run(world, ...of(world, '--dry-run'));

    expect(code).toBe(0);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    expect(replayFiles(world)).toEqual([]);
    expect(stdout).toContain(
      "A replay of checkpoint 'Before UAT' (of DEV1, taken 2026-11-10 09:14 UTC) into DEV2 " +
        'would create copies of 9 of its records there, parents first, with new Ids; nothing ' +
        'DEV2 holds is changed or deleted.',
    );
    expect(stdout).toContain('  Account: 3 to insert of 3');
    expect(stdout).toContain(
      'owners: 0 kept, 9 to the user who replays — their user is not in DEV2: 9',
    );
    expect(stdout).toContain(
      'To replay it: pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts replay ' +
        `--checkpoint ${world.checkpoint.checkpointId} --target DEV2`,
    );
    // The checkpoint's own org was never reached: only the other org's session was loaded.
    expect(vi.mocked(loadOrg).mock.calls).toEqual([['DEV2']]);
  });

  it('names the texts of one line it reads and the keys it writes as read that hold personal data', () => {
    const lines = replayMaskingLines({
      choices: { mask: true, anonymizationMode: 'everything' },
      target: { name: 'DEV2' },
      summary: {
        masked: {
          fields: [],
          shortTexts: ['Contact.Badge__c', 'Task.Subject'],
          heldInKeys: { Contact: { Legacy_Id__c: 2 } },
          textsCut: { Task: { Subject: 1 } },
        },
      },
    } as unknown as Parameters<typeof replayMaskingLines>[0]);

    expect(lines).toContain(
      'read for the personal data they hold, which is replaced where it stands, texts of one ' +
        'line: Contact.Badge__c, Task.Subject',
    );
    expect(lines.at(-1)).toMatch(
      /^text cut to the length of its field, its end left out: Task\.Subject \(1 record\(s\)\): /,
    );
    expect(lines.at(-2)).toMatch(
      /^written as read though personal data was found in it: Contact\.Legacy_Id__c \(2 record\(s\)\): an External ID, or a field DEV2 holds unique, /,
    );
  });

  it('says of a masked replay where it read the org’s classification, and in which mode it masks', async () => {
    const world = await made();

    expect(await run(world, ...of(world, '--dry-run', '--mask'))).toBe(0);

    expect(stdout).toContain(
      'classification: as DEV2 holds it, for Account, Contact — the checkpoint keeps none of it',
    );
    expect(stdout).not.toContain('masked in the mode everything');

    expect(await run(world, ...of(world, '--dry-run', '--anonymize-everything', '--json'))).toBe(0);
    const answer = JSON.parse(stdout) as {
      choices: Record<string, unknown>;
      replay: { masked: Record<string, unknown> };
    };
    expect(answer.choices).toMatchObject({ mask: true, anonymizationMode: 'everything' });
    expect(answer.replay.masked).toMatchObject({
      classification: { checkpoint: [], target: ['Account', 'Contact'], detectorOnly: [] },
      redactedFreeText: [],
    });
    // Its company names are masked too, as the mode says.
    expect(answer.replay.masked.fields).toContain('Account.Name');

    expect(await run(world, ...of(world, '--dry-run', '--anonymize-everything'))).toBe(0);
    expect(stdout).toContain(
      "masked in the mode everything: account and company names, an assistant's name, a name in a " +
        'field such as Spouse_Name__c, the Name of a custom object whose own fields say its ' +
        "records are people, websites, the rest of most addresses, a person's number in a " +
        'Number field such as Mobile__c and a birthdate under a name such as Born_On__c too',
    );
    expect(stdout).toContain(
      'To replay it: pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts replay ' +
        `--checkpoint ${world.checkpoint.checkpointId} --target DEV2 --anonymize-everything`,
    );
  });

  it('names each file it leaves where it was, however many: a checkpoint keeps no file’s content', async () => {
    const records = replayCheckpointSpec({ accounts: 1, perAccount: 0, mark: 'files' });
    const files = Array.from({ length: 10 }, (_, at) => ({
      Id: idOf('069', at + 1),
      Title: `Signed contract ${at + 1}`,
    }));
    const world = await made({
      spec: { objects: [...records.objects, { objectApiName: 'ContentDocument', rows: files }] },
    });

    expect(await run(world, ...of(world, '--dry-run'))).toBe(0);

    expect(stdout).toContain(
      "10 file(s) left where they were, a checkpoint keeping no file's content:",
    );
    for (let n = 1; n <= 10; n++) {
      expect(stdout).toContain(`  ContentDocument 'Signed contract ${n}'\n`);
    }
  });

  it('answers with --json what the replay would do, in its own keys', async () => {
    const world = await made();

    expect(await run(world, ...of(world, '--dry-run', '--json'))).toBe(0);

    const answer = JSON.parse(stdout) as Record<string, unknown>;
    expect(answer).toMatchObject({
      command: 'replay',
      dryRun: true,
      checkpoint: {
        id: world.checkpoint.checkpointId,
        name: 'Before UAT',
        organizationId: SOURCE_ORG_ID,
        takenAt: '2026-11-10T09:14:00.000Z',
        tier: 'sandbox',
        annex: true,
      },
      target: { alias: 'DEV2', organizationId: TARGET_ORG_ID },
      choices: { owners: 'same', mask: false, contactPoints: 'neutralized' },
      replay: {
        records: { toCreate: 9, linkedById: 0, linkedByKey: 0, refusedBeforeWrite: 0 },
        owners: { kept: 0, toRunningUser: 9 },
        auditDates: 'new',
      },
      removeWith:
        'pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts replay --checkpoint ' +
        `${world.checkpoint.checkpointId} --target DEV2 --remove`,
      exit: 0,
    });
    expect((answer.plan as { perObject: unknown[] }).perObject).toHaveLength(2);
    expect(answer).not.toHaveProperty('posted');
    expect(answer).not.toHaveProperty('dataset');
  });

  it('refuses the checkpoint’s own org, naming a rewind, before reading anything of it: exit 1', async () => {
    const world = await made({ target: { organizationId: SOURCE_ORG_ID } });

    const code = await run(world, ...of(world, '--dry-run', '--json'));

    expect(code).toBe(1);
    const answer = JSON.parse(stdout) as { refusalCodes?: string[]; refusals?: string[] };
    expect(answer.refusalCodes).toEqual(['REPLAY_SAME_ORG']);
    expect(answer.refusals?.[0]).toContain('rewind that org to the checkpoint instead');
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('refuses to replay again over records someone changed since, its code and its way out under --json as on the terminal, the way out played', async () => {
    const world = await made();
    expect(await run(world, ...of(world, '--yes'))).toBe(0);
    const [contact] = world.target.org.all('Contact');
    world.target.org.edit('Contact', String(contact.Id), { LastName: 'Changed since' });
    world.target.org.touch('Contact', String(contact.Id), '2099-01-01T00:00:00.000+0000');

    expect(await run(world, ...of(world, '--again', '--dry-run', '--json'))).toBe(1);

    const answer = JSON.parse(stdout) as {
      refused?: { code: string; message: string };
      refusals?: string[];
      refusalCodes?: string[];
      error?: unknown;
    };
    expect(answer.refused?.code).toBe('REPLACE_LEAVES_RECORDS');
    expect(answer.refused?.message).toContain(
      "To delete nothing of anyone's, delete the records of the replay but these (--remove)",
    );
    expect(answer.refusals).toEqual([answer.refused?.message]);
    expect(answer.refusalCodes).toEqual(['REPLACE_LEAVES_RECORDS']);
    expect(answer).not.toHaveProperty('error');
    // What an environment's plan says of it: that reason, once, and its code.
    const planned = replayDryRunCount(readReplayDryRun(stdout));
    expect(planned.refusal).toBe(answer.refused?.message);
    expect(planned.refusalCodes).toEqual(['REPLACE_LEAVES_RECORDS']);
    // On the terminal, its line; and the replay itself, refused before it writes.
    expect(await run(world, ...of(world, '--again', '--dry-run'))).toBe(1);
    expect(stdout + stderr).toContain('refused (REPLACE_LEAVES_RECORDS): Deleting what the');
    expect(await run(world, ...of(world, '--again', '--yes', '--json'))).toBe(1);
    expect((JSON.parse(stdout) as typeof answer).refused?.code).toBe('REPLACE_LEAVES_RECORDS');
    expect(held(world)).toEqual({ accounts: 3, contacts: 6 });

    // The way out it names first: deleted but for what was changed, then
    // replayed beside it.
    const changed = () =>
      world.target.org.all('Contact').filter((row) => row.LastName === 'Changed since').length;
    expect(await run(world, ...of(world, '--remove', '--yes'))).toBe(3);
    expect(held(world).contacts).toBe(1);
    expect(changed()).toBe(1);
    expect(await run(world, ...of(world, '--yes'))).toBe(0);
    expect(held(world).contacts).toBe(7);
    expect(changed()).toBe(1);

    // And the other: each replay taken back with what was changed, then replayed.
    expect(await run(world, ...of(world, '--remove', '--include-changed', '--yes'))).toBe(0);
    expect(await run(world, ...of(world, '--remove', '--include-changed', '--yes'))).toBe(0);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    expect(await run(world, ...of(world, '--yes'))).toBe(0);
    expect(held(world)).toEqual({ accounts: 3, contacts: 6 });
  });

  it('leaves at its removal the contact its own user changed while a call of the replay waited for the connection to come back, until what changed goes too', async () => {
    const world = await made();
    const { org } = world.target;
    const create = org.create.bind(org);
    let theirs: string | undefined;
    vi.spyOn(org, 'create').mockImplementation(async (objectApiName, records) => {
      const answers = await create(objectApiName, records);
      if (objectApiName === 'Contact' && theirs === undefined) {
        theirs = String(org.all('Contact')[0]?.Id);
        org.edit('Contact', theirs, { LastName: 'By hand' });
        changedAsItWrote('Contact', [theirs]);
      }
      return answers;
    });
    expect(await run(world, ...of(world, '--yes'))).toBe(0);

    expect(await run(world, ...of(world, '--remove', '--yes'))).toBe(3);

    expect(org.all('Contact')).toMatchObject([{ Id: theirs, LastName: 'By hand' }]);
    expect(await run(world, ...of(world, '--remove', '--include-changed', '--yes'))).toBe(0);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('says of an org that takes none of the checkpoint’s objects what to give its user, never to extract a dataset again', async () => {
    const world = await made();
    vi.spyOn(world.target, 'describeOf').mockImplementation(() => {
      throw new Error('NOT_FOUND: The requested resource does not exist');
    });

    expect(await run(world, ...of(world, '--dry-run', '--json'))).toBe(1);

    const { refused } = JSON.parse(stdout) as { refused: { code: string; message: string } };
    expect(refused).toEqual({
      code: 'GUARD_REFUSED',
      message:
        'None of the checkpoint’s records can go into DEV2. It does not have the objects they ' +
        'are of, or the user connected may not see or create them, or each record needs what ' +
        'DEV2 lacks, such as an active currency. Nothing was written. Give that user Read and ' +
        'Create on these objects, or DEV2 what the records need, or replay into another org; ' +
        'then run the dry run again.',
    });
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('says that the other org did not answer when its describes failed, never to give a user rights it may have', async () => {
    const world = await made();
    vi.spyOn(world.target, 'describeOf').mockImplementation(() => {
      throw new Error('SERVER_UNAVAILABLE: 503 Service Unavailable');
    });

    expect(await run(world, ...of(world, '--dry-run', '--json'))).toBe(1);

    const answer = JSON.parse(stdout) as { error?: { code: string; message: string } };
    expect(answer.error?.code).toBe('PREVIEW_ERROR');
    expect(answer.error?.message).toContain('503 Service Unavailable');
    expect(answer).not.toHaveProperty('refused');
    expect(stdout + stderr).not.toContain('Give that user Read and Create');
    // Nor does the replay itself write a part of the checkpoint for it.
    expect(await run(world, ...of(world, '--yes', '--json'))).toBe(1);
    expect(stdout + stderr).toContain('503 Service Unavailable');
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('says under --json why a dry run came to no count when a read of the other org failed, which an environment’s plan says too', async () => {
    const world = await made();
    vi.spyOn(world.target.org, 'query').mockRejectedValue(
      new Error('UNKNOWN_EXCEPTION: the org did not answer'),
    );

    expect(await run(world, ...of(world, '--dry-run', '--json'))).toBe(1);

    const answer = JSON.parse(stdout) as { error?: { code: string; message: string } };
    expect(answer.error?.code).toBe('PREVIEW_ERROR');
    expect(answer.error?.message).toContain('the org did not answer');
    expect(answer).not.toHaveProperty('refused');
    const planned = replayDryRunCount(readReplayDryRun(stdout));
    expect(planned.refusal).toContain('the org did not answer');
    expect(planned.refusalCodes).toEqual([answer.error?.code]);
  });

  it('refuses a sandbox’s checkpoint taken before 1.81 unless masked or declared to hold no real data, and keeps the declaration in the audit trail', async () => {
    const world = await made({ annex: false, org: { dataStorageMaxMB: undefined } });

    expect(await run(world, ...of(world, '--dry-run'))).toBe(1);
    expect(stderr + stdout).toContain('REPLAY_COPY_UNKNOWN');
    expect(stderr + stdout).toContain('--no-real-data');

    expect(await run(world, ...of(world, '--no-real-data', '--yes'))).toBe(0);
    expect(held(world)).toEqual({ accounts: 3, contacts: 6 });
    const trail = new AuditTrailStore(
      fileConfigStore(join(world.dir, 'replays', REPLAY_AUDIT_FILE)),
    )
      .list()
      .entries.filter((entry) => entry.action === 'checkpoint_replay');
    expect(trail[0]).toMatchObject({
      outcome: 'success',
      details: { replayNoRealDataDeclared: true, replayMasked: false },
    });
  });
});

describe('sandforge checkpoint replay', () => {
  it('replays after its dry run, held to the count it gave, and says how to delete what it created: exit 0', async () => {
    const world = await made();
    const handled = vi.spyOn(FrozenDatasetHandler.prototype, 'handle');

    const code = await run(world, ...of(world, '--yes'));

    expect(code).toBe(0);
    // Its dry run, then its load, bound to the 9 records that dry run counted.
    const asked = handled.mock.calls.map(
      ([message]) => message as unknown as { type: string; payload: Record<string, unknown> },
    );
    expect(asked.map((message) => message.type)).toEqual(['frozen:load:preview', 'frozen:load']);
    expect(asked[1].payload).toMatchObject({
      maxRecords: 9,
      replay: { organizationId: SOURCE_ORG_ID, checkpointId: world.checkpoint.checkpointId },
    });
    expect(held(world)).toEqual({ accounts: 3, contacts: 6 });
    expect(replayFiles(world)).toEqual([
      `counting-contract.${TARGET_ORG_ID}.json`,
      `referenceid-mapping.${TARGET_ORG_ID}.json`,
      'replay.json',
    ]);
    // Its plan first, then what it did.
    expect(stdout.indexOf('would create copies of 9')).toBeLessThan(
      stdout.indexOf('replay: completed'),
    );
    expect(stdout).toContain(
      'To delete what it created: pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts ' +
        `replay --checkpoint ${world.checkpoint.checkpointId} --target DEV2 --remove`,
    );
  });

  describe('whose other org ends its session at the last call', () => {
    /** The world, its contacts refused by a session the other org ended. */
    async function cutAtTheContacts(): Promise<ReplayWorld> {
      const world = await made();
      const { target } = world;
      const writer = target.writer.bind(target);
      vi.spyOn(target, 'writer').mockImplementation(() => {
        const own = writer();
        return {
          ...own,
          insert: async (orgId, objectApiName, ...rest) => {
            if (objectApiName === 'Contact') {
              throw Object.assign(new Error('Session expired or invalid'), {
                errorCode: 'INVALID_SESSION_ID',
              });
            }
            return own.insert(orgId, objectApiName, ...rest);
          },
        };
      });
      return world;
    }

    it('says per object what it had created, and how to delete it: exit 1', async () => {
      const world = await cutAtTheContacts();

      expect(await run(world, ...of(world, '--yes'))).toBe(1);

      expect(held(world)).toEqual({ accounts: 3, contacts: 0 });
      const said = stdout + stderr;
      expect(said).toContain('before the replay ended, it had written this:');
      expect(said).toContain('  Account: 3 inserted');
      expect(said).toContain(
        `replay --checkpoint ${world.checkpoint.checkpointId} --target DEV2 --remove`,
      );
    });

    it('answers with --json the same counts, how it ended, why, and the line that deletes them', async () => {
      const world = await cutAtTheContacts();

      expect(await run(world, ...of(world, '--yes', '--json'))).toBe(1);

      const answer = JSON.parse(stdout) as Record<string, unknown>;
      expect(answer).toMatchObject({
        action: 'replay',
        status: 'failure',
        objects: [
          { objectApiName: 'Account', inserted: 3 },
          { objectApiName: 'Contact', inserted: 0, notSent: 6 },
        ],
        error: { code: 'LOAD_ERROR', message: expect.stringContaining('Session expired') },
        removeWith: expect.stringContaining('--remove'),
        exit: 1,
      });
      expect(await run(world, ...of(world, '--remove', '--yes'))).toBe(0);
      expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    });
  });

  it('refuses a replay past --max-records without a word of a change, then goes with the bound its refusal asks for: exit 1, then 0', async () => {
    const world = await made();

    expect(await run(world, ...of(world, '--max-records', '3', '--yes'))).toBe(1);

    const past =
      'This replay would create 9 record(s), more than the 3 it may: nothing was written.';
    expect(stdout).toContain(`a replay would be refused (MAX_RECORDS): ${past} Its dry run counts`);
    expect(stdout + stderr).not.toContain('changed since');
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });

    expect(await run(world, ...of(world, '--max-records', '9', '--yes'))).toBe(0);
    expect(held(world)).toEqual({ accounts: 3, contacts: 6 });
  });

  it('says that something changed when the replay would create more than the dry run it has just made counted', async () => {
    const world = await made();
    const plan = FrozenDatasetLoader.prototype.planLoad;
    // One account fewer than the load then finds.
    vi.spyOn(FrozenDatasetLoader.prototype, 'planLoad').mockImplementation(async function (
      this: FrozenDatasetLoader,
      ...asked
    ) {
      const planned = await plan.apply(this, asked);
      return {
        ...planned,
        perObject: planned.perObject.map((object) =>
          object.objectApiName === 'Account'
            ? { ...object, toInsert: object.toInsert - 1 }
            : object,
        ),
      };
    });

    expect(await run(world, ...of(world, '--yes'))).toBe(1);

    expect(stdout).toContain(
      'This replay would create 9 record(s), more than the 8 its dry run counted: nothing was ' +
        "written. The checkpoint's records or DEV2 changed since: run its dry run again",
    );
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('says, on stderr and under notes, that git may commit the folder its replays are kept in, until the line it gives is added', async () => {
    const world = await made();
    // The folder the replays are kept in, in a home folder kept in git.
    const home = realpathSync(world.dir);
    const journal = join(home, 'state');
    mkdirSync(join(home, '.git'));
    vi.stubEnv('HOME', home);
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', journal);
    const line = of(world, '--store', join(world.dir, 'checkpoints'), '--dry-run', '--json');

    expect(await run(world, ...line)).toBe(0);
    const { notes } = JSON.parse(stdout) as { notes?: string[] };
    expect(notes).toEqual([expect.stringContaining('git may commit what SandForge keeps in ')]);
    expect(notes?.[0]).toContain(`Add /checkpoints/ to ${join(home, '.gitignore')}`);
    expect(stderr.split(`warning: ${notes?.[0]}`)).toHaveLength(2);

    writeFileSync(join(home, '.gitignore'), '/checkpoints/\n');
    expect(await run(world, ...line)).toBe(0);
    expect(JSON.parse(stdout)).not.toHaveProperty('notes');
    expect(stderr).not.toContain('git may commit');
  });

  it('writes the records it does not refuse and ends partial, exit 3, when it refused others of the checkpoint before anything was written, each said with its way out', async () => {
    // A real replay refused 4 accounts in a currency the other org had not
    // activated, wrote the 113 others, and exited 0: a pipeline gated on it
    // went on as if the checkpoint were all there.
    const spec = replayCheckpointSpec({ accounts: 3, perAccount: 2, mark: 'currency' });
    const currencies = ['USD', 'GBP', 'USD'];
    const world = await made({
      spec: {
        objects: spec.objects.map((object) =>
          object.objectApiName === 'Account'
            ? {
                ...object,
                rows: object.rows.map((row, at) => ({ ...row, CurrencyIsoCode: currencies[at] })),
              }
            : object,
        ),
      },
      target: { currencies: ['USD', 'EUR'] },
    });

    expect(await run(world, ...of(world, '--dry-run', '--json'))).toBe(0);
    const dry = JSON.parse(stdout) as { replay: Record<string, unknown>; exit: number };
    expect(dry.exit).toBe(0);
    expect(dry.replay['refused']).toEqual([
      {
        object: 'Account',
        records: 1,
        reason: 'inactiveCurrency',
        path: 'activate GBP in DEV2, or leave Account out',
      },
      {
        object: 'Contact',
        records: 2,
        reason: 'parentRefused',
        path: 'its Account is refused: lift that first',
      },
    ]);

    const code = await run(world, ...of(world, '--yes', '--json'));

    expect(code).toBe(3);
    expect(held(world)).toEqual({ accounts: 2, contacts: 4 });
    const answer = JSON.parse(stdout) as {
      exit: number;
      objects: Array<{ objectApiName: string; inserted: number; failed: number }>;
      replay: { refused: unknown[] };
    };
    expect(answer.exit).toBe(3);
    expect(answer.replay.refused).toHaveLength(2);
    expect(stderr).toContain(
      'refused before anything is written: Account 1 — their currency is not active in the ' +
        'other org: activate GBP in DEV2, or leave Account out',
    );
  });

  it('says by field, in its dry run and once it ran, the picklist values the other org does not take, and writes their records without them', async () => {
    const fields = describedFields({ personAccounts: true, multiCurrency: false });
    const records = replayCheckpointSpec({ accounts: 3, perAccount: 1, mark: 'tier' });
    const world = await made({
      spec: {
        objects: records.objects.map((object) =>
          object.objectApiName === 'Account'
            ? {
                ...object,
                rows: object.rows.map((row, n) => ({ ...row, Tier__c: n < 2 ? 'Gold' : 'Silver' })),
              }
            : object,
        ),
      },
      target: {
        fields: {
          ...fields,
          Account: [
            ...(fields.Account ?? []),
            {
              name: 'Tier__c',
              type: 'picklist',
              createable: true,
              nillable: true,
              defaultedOnCreate: false,
              restrictedPicklist: true,
              picklistValues: [{ value: 'Silver', active: true }],
            },
          ],
        },
      },
    });
    const line = "  Account.Tier__c: 2 record(s), not on the field's list, left out\n";

    expect(await run(world, ...of(world, '--dry-run'))).toBe(0);
    expect(stdout).toContain(
      "picklist values the target's lists do not hold, which would be left out or replaced " +
        `(to keep one, add it to its field's list there):\n${line}`,
    );
    expect(await run(world, ...of(world, '--dry-run', '--json'))).toBe(0);
    expect(replayDryRunCount(readReplayDryRun(stdout)).notes).toContain(
      `a picklist value the target does not take — ${line.trim()} (to keep it, add it to its field's list there)`,
    );

    expect(await run(world, ...of(world, '--yes'))).toBe(0);
    expect(stdout).toContain(
      "picklist values the target's lists do not hold, left out or replaced " +
        `(to keep one, add it to its field's list there):\n${line}`,
    );
    expect(held(world)).toEqual({ accounts: 3, contacts: 3 });
  });

  it('says a currency the other org has not activated is to activate there, and one that is none to set in the checkpoint’s org', async () => {
    const spec = replayCheckpointSpec({ accounts: 3, perAccount: 0, mark: 'currency' });
    const world = await made({
      spec: {
        objects: spec.objects.map((object) =>
          object.objectApiName === 'Account'
            ? {
                ...object,
                rows: object.rows.map((row, at) => ({
                  ...row,
                  CurrencyIsoCode: ['USD', 'GBP', '000'][at],
                })),
              }
            : object,
        ),
      },
      target: { currencies: ['USD', 'EUR'] },
    });

    expect(await run(world, ...of(world, '--dry-run'))).toBe(0);

    expect(stdout).toContain(
      'GBP: 1 record(s) refused — the currency is not active in DEV2: activate it there, or ' +
        'leave those records out',
    );
    expect(stdout).toContain(
      '000: 1 record(s) refused — no valid currency: set one on them in the checkpoint’s org and ' +
        'take the checkpoint again, or leave those records out',
    );
    expect(stdout).not.toContain('activate 000');
  });

  it('stops at its question with no terminal, its plan said and nothing written: exit 2', async () => {
    const world = await made();

    const code = await run(world, ...of(world));

    expect(code).toBe(2);
    expect(stdout).toContain('would create copies of 9');
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('writes nothing into an org that delivers its emails, for a flow a managed package hides, until they are accepted: exit 1', async () => {
    const world = await made();
    deliversEmails = true;
    vi.mocked(TargetAutomationReader.prototype.read).mockResolvedValue(hiddenFlow);

    const code = await run(world, ...of(world, '--yes', '--accept-automation'));

    expect(stdout + stderr).toContain('EMAILS_NOT_ACCEPTED');
    expect(stdout + stderr).toContain(HIDDEN_FLOW_LABEL);
    expect(code).toBe(1);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('verifies the last replay, then removes it — the checkpoint deleted meanwhile — leaving the other org as it was', async () => {
    const world = await made();
    expect(await run(world, ...of(world, '--yes'))).toBe(0);

    expect(await run(world, ...of(world, '--verify'))).toBe(0);
    expect(stdout).toContain('verification: PASSED');

    expect((await world.store.delete(world.checkpoint.checkpointId)).outcome).toBe('deleted');
    expect(await run(world, ...of(world, '--remove', '--preview'))).toBe(0);
    expect(stdout).toContain('preview: what a removal would do; nothing was deleted');
    expect(held(world)).toEqual({ accounts: 3, contacts: 6 });

    expect(await run(world, ...of(world, '--remove', '--yes'))).toBe(0);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    expect(stdout).toContain('removal: SUCCESS');
  });

  it('settles at a word the call of a replay killed during its first, naming that word and no file to delete', async () => {
    const world = await made();
    expect(await run(world, ...of(world, '--yes'))).toBe(0);
    const { dir } = world.replays.folderOf(SOURCE_ORG_ID, world.checkpoint.checkpointId);
    const mapping = join(dir, `referenceid-mapping.${TARGET_ORG_ID}.json`);
    const sentAt = '2026-12-01T10:02:00.000Z';
    // The replay's own mapping gone, a journal names one call and nothing else.
    const journal = mapping.replace(/\.json$/, '.load-1796119200000.ndjson');
    writeFileSync(
      journal,
      [
        { journal: { startedAt: '2026-12-01T10:00:00.000Z', pid: 2_147_483_646 } },
        { at: sentAt, object: 'Contact', sending: 150 },
      ]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join(''),
    );
    rmSync(mapping);

    // The call stays named: the preview ends as the removal does.
    expect(await run(world, ...of(world, '--remove', '--yes'))).toBe(3);
    expect(await run(world, ...of(world, '--remove', '--preview'))).toBe(3);
    const word = `--accept-unread-call Contact@${sentAt}`;
    expect(stdout + stderr).toContain(`${word} settles the call at your word, deleting nothing`);
    expect(stdout + stderr).not.toContain('.load-1796119200000.ndjson');
    // Until then the next replay into the org is refused for the call.
    expect(await run(world, ...of(world, '--yes'))).toBe(1);

    expect(await run(world, ...of(world, '--remove', ...word.split(' ')))).toBe(0);
    expect(existsSync(journal)).toBe(true);
    expect(await run(world, ...of(world, '--remove', '--preview'))).toBe(0);
    expect(stdout + stderr).not.toContain('--accept-unread-call');
  });

  describe('into a sandbox the editor marks Staging', () => {
    /** The world of a test, its other org marked as the editor marks it. */
    async function marked(): Promise<ReplayWorld> {
      const world = await made();
      await keepStagingMark(TARGET_ORG_ID, true);
      return world;
    }
    const refusal = stagingRefusal('DEV2', 'replay');

    it('is refused with --yes until --accept-staging, exit 1, nothing written, and its dry run says so, with no line that would run it', async () => {
      const world = await marked();

      expect(await run(world, ...of(world, '--yes', '--json'))).toBe(1);
      expect(JSON.parse(stdout)).toMatchObject({ refused: refusal, exit: 1 });
      expect(held(world)).toEqual({ accounts: 0, contacts: 0 });

      expect(await run(world, ...of(world, '--dry-run'))).toBe(1);
      expect(stdout).toContain(`would be refused (STAGING_UNCONFIRMED): ${refusal.message}`);
      expect(stdout).not.toContain('To replay it:');

      // Its way out: the line of the dry run told so, typed as it gives it.
      expect(await run(world, ...of(world, '--dry-run', '--accept-staging'))).toBe(0);
      const given = /^To replay it: .*?sandforge-checkpoint\.ts (.*)$/m.exec(stdout)?.[1] ?? '';
      expect(given).toContain('--accept-staging');
      expect(await run(world, ...wordsOf(given), '--yes')).toBe(0);
      expect(held(world)).toEqual({ accounts: 3, contacts: 6 });
    });

    it('answers an environment, which asks for it once in its own words, without that refusal', async () => {
      const world = await marked();
      const heard = async (...flags: string[]) => {
        expect(await run(world, ...of(world, ...flags, '--json'))).toBe(1);
        expect(stdout).toContain('STAGING_UNCONFIRMED');
        const { stdout: answer, staging } = stagingHeard(stdout);
        expect(staging).toBe(true);
        expect(answer).not.toContain('STAGING_UNCONFIRMED');
        return answer;
      };

      const planned = replayDryRunCount(readReplayDryRun(await heard('--dry-run')));
      expect(planned).toMatchObject({ total: 9 });
      expect(planned).not.toHaveProperty('refusal');

      expect(await run(world, ...of(world, '--yes', '--accept-staging'))).toBe(0);
      const preview = readReplayPreview(await heard('--remove', '--preview'));
      expect(preview.preview.planned).toBe(9);
      expect(preview.refusals).toEqual([]);
      expect(preview).not.toHaveProperty('refusalCodes');
    });

    it('reads the mark in the store --store names too', async () => {
      const world = await made();
      const root = join(world.dir, 'elsewhere');
      cpSync(join(world.dir, 'checkpoints'), root, { recursive: true });
      await keepStagingMark(TARGET_ORG_ID, true, { root });

      const code = await run(world, ...of(world, '--yes', '--store', root));

      expect(code).toBe(1);
      expect(stderr + stdout).toContain('refused (STAGING_UNCONFIRMED)');
      expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    });

    it('asks its name typed at a terminal, as the page does, and writes nothing for any other answer', async () => {
      const world = await marked();
      const asked = vi.mocked(typed);
      asked.mockResolvedValueOnce('dev').mockResolvedValueOnce('DEV2');

      await run(world, ...of(world));
      expect(asked).toHaveBeenLastCalledWith(
        expect.stringMatching(
          /^DEV2 is a sandbox marked Staging, which may hold real data\. Replay checkpoint .* Type DEV2 to replay it:$/,
        ),
      );
      expect(stdout).toContain('Nothing written.');
      expect(held(world)).toEqual({ accounts: 0, contacts: 0 });

      expect(await run(world, ...of(world))).toBe(0);
      expect(held(world)).toEqual({ accounts: 3, contacts: 6 });
    });

    it('asks before its removal deletes there: refused with --yes until --accept-staging, and its preview says so', async () => {
      const world = await marked();
      expect(await run(world, ...of(world, '--yes', '--accept-staging'))).toBe(0);
      const removal = stagingRefusal('DEV2', 'removal');

      expect(await run(world, ...of(world, '--remove', '--preview'))).toBe(1);
      expect(stdout).toContain(`would be refused (STAGING_UNCONFIRMED): ${removal.message}`);
      expect(await run(world, ...of(world, '--remove', '--yes', '--json'))).toBe(1);
      expect(JSON.parse(stdout)).toMatchObject({ refused: removal });
      expect(held(world)).toEqual({ accounts: 3, contacts: 6 });

      expect(await run(world, ...of(world, '--remove', '--yes', '--accept-staging'))).toBe(0);
      expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    });

    it('is verified without a word of it: a verification only reads', async () => {
      const world = await marked();
      expect(await run(world, ...of(world, '--yes', '--accept-staging'))).toBe(0);

      expect(await run(world, ...of(world, '--verify'))).toBe(0);
      expect(stdout).not.toContain(stagingWords('DEV2'));
      expect(await run(world, ...of(world, '--verify', '--accept-staging'))).toBe(2);
    });
  });

  it('asks the checkpoint it takes first in the other org as a replay’s, never as a Frozen load’s', async () => {
    const world = await made();
    checkpointsFor.splice(0);

    await run(world, ...of(world, '--dry-run', '--checkpoint-first'));

    // Named "Before checkpoint replay …" in the list of the other org's checkpoints.
    expect(checkpointsFor).toEqual(['replay']);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('replays again over what it created alone, its counts the same', async () => {
    const world = await made();
    expect(await run(world, ...of(world, '--yes'))).toBe(0);

    expect(await run(world, ...of(world, '--again', '--yes'))).toBe(0);

    expect(held(world)).toEqual({ accounts: 3, contacts: 6 });
  });

  it('counts as deleted, of the replays before, what the org deleted, and says apart a record already gone', async () => {
    const world = await made();
    expect(await run(world, ...of(world, '--yes'))).toBe(0);
    const [contact] = world.target.org.all('Contact');
    world.target.org.hardDelete('Contact', String(contact.Id));

    expect(await run(world, ...of(world, '--again', '--yes'))).toBe(0);

    expect(stdout + stderr).toContain(
      'purge of earlier replays: 8 deleted, 0 deactivated, 0 failed, 1 already gone',
    );
    expect(held(world)).toEqual({ accounts: 3, contacts: 6 });

    // None gone since: the line says nothing of it, and --json holds no count of it.
    expect(await run(world, ...of(world, '--again', '--yes', '--json'))).toBe(0);
    expect(stderr).toContain('purge of earlier replays: 9 deleted, 0 deactivated, 0 failed\n');
    const { result } = JSON.parse(stdout) as { result: { purge: Record<string, unknown> } };
    expect(result.purge.deleted).toEqual({ Account: 3, Contact: 6 });
    expect(result.purge).not.toHaveProperty('alreadyGone');
  });

  it('says a replay again in a replay’s words, never as a reload of earlier loads', async () => {
    const world = await made();
    expect(await run(world, ...of(world, '--yes'))).toBe(0);
    let said = '';
    for (const line of [of(world, '--again', '--dry-run'), of(world, '--again', '--yes')]) {
      await run(world, ...line);
      said += stdout + stderr;
    }

    expect(said).toContain('replay: completed');
    expect(said).not.toMatch(/\bloads?\b|\breload|\bloaded\b|dataset/i);
  });

  it('replays, lists and takes back from a folder no repository holds, in its own store and in one --store names', async () => {
    // Refused there with "Name a store outside any repository with --store",
    // which was refused the same way.
    const world = await made();
    vi.spyOn(process, 'cwd').mockReturnValue(world.dir);

    for (const store of [[], ['--store', join(world.dir, 'checkpoints')]]) {
      expect(await run(world, ...of(world, ...store, '--yes'))).toBe(0);
      expect(held(world)).toEqual({ accounts: 3, contacts: 6 });
      expect(await run(world, 'replays', ...store, '--json')).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject([{ inPlace: 9 }]);
      expect(await run(world, ...of(world, ...store, '--remove', '--yes'))).toBe(0);
      expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
    }
  });

  it('keeps the replays of a store --store names in that store, and names it in the command that deletes them', async () => {
    const world = await made();
    const store = join(world.dir, 'checkpoints');

    expect(await run(world, ...of(world, '--store', store, '--yes', '--json'))).toBe(0);

    const folder = join(store, '.replays', SOURCE_ORG_ID, world.checkpoint.checkpointId);
    expect(readdirSync(folder)).toContain(`referenceid-mapping.${TARGET_ORG_ID}.json`);
    // Nothing in the editor's own replays: a run of another store keeps its own.
    expect(replayFiles(world)).toEqual([]);
    const removeWith =
      'pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts replay --checkpoint ' +
      `${world.checkpoint.checkpointId} --target DEV2 --store ${typedWord(store)} --remove`;
    expect(JSON.parse(stdout)).toMatchObject({ removeWith });

    expect(await run(world, 'replays', '--store', store, '--json')).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject([{ inPlace: 9, removeWith }]);
    expect(await run(world, ...of(world, '--store', store, '--remove', '--yes'))).toBe(0);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('says no word of a dataset in anything a replay prints, its removal and verification included', async () => {
    const world = await made();
    let said = '';
    for (const line of [
      of(world, '--dry-run'),
      of(world, '--yes'),
      of(world, '--verify'),
      of(world, '--remove', '--preview'),
      of(world, '--remove', '--yes'),
      of(world, '--verify'),
    ]) {
      await run(world, ...line);
      said += stdout + stderr;
    }

    // The verification after the removal names the replay's way, not a load's.
    expect(said).toContain(
      'refused (LOAD_REMOVED): The records the last replay created were deleted on ',
    );
    expect(said).toContain('Replay the checkpoint again, then verify.');
    expect(said).not.toMatch(/dataset/i);
    expect(said).not.toMatch(/frozen/i);
    expect(said).not.toMatch(/\bsas\b/);
  });
});

/** An account and its contact, whose email DataOps can mask. */
const REACHABLE = {
  objects: [
    { objectApiName: 'Account', rows: [{ Id: idOf('001', 1), Name: 'SFENV reachable' }] },
    {
      objectApiName: 'Contact',
      rows: [
        {
          Id: idOf('003', 1),
          LastName: 'SFENV reachable',
          Email: 'reachable@example.com',
          AccountId: idOf('001', 1),
        },
      ],
    },
  ],
};

describe('sandforge checkpoint replay --dry-run, every refusal and the line it hands on', () => {
  it('refuses a dry run whose records take more data storage than the other org has left, naming --objects, with no line that would replay it whole: exit 1', async () => {
    // Run for real: 13 MB of a checkpoint into an org with 5 MB left. Its dry
    // run said the figures alone, the refusal kept under replay.storage, and
    // with what the org runs accepted it ended 0 on a line that replayed it all.
    const world = await made({ accounts: 650, perAccount: 10 });
    storageLeft = { Max: 5, Remaining: 5 };

    const code = await run(world, ...of(world, '--dry-run', '--accept-automation', '--json'));

    expect(code).toBe(1);
    const answer = JSON.parse(stdout) as {
      refusalCodes?: string[];
      refusals?: string[];
      replay?: { storage?: { refusal?: { code: string } } };
      exit: number;
    };
    expect(answer.refusalCodes).toEqual(['FROZEN_STORAGE_EXCEEDED']);
    expect(answer.refusals?.[0]).toContain('(--objects A,B)');
    expect(answer.replay?.storage?.refusal?.code).toBe('FROZEN_STORAGE_EXCEEDED');
    expect(answer.exit).toBe(1);
    expect(stderr).toContain('a replay would be refused (FROZEN_STORAGE_EXCEEDED): ');
    expect(stderr).not.toContain('To replay it:');
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });

    // The way out it names fits: the accounts alone, and the line that replays them.
    expect(await run(world, ...of(world, '--dry-run', '--objects', 'Account'))).toBe(0);
    expect(stdout).not.toContain('would be refused');
    expect(stdout).toContain(
      'To replay it: pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts replay ' +
        `--checkpoint ${world.checkpoint.checkpointId} --target DEV2 --objects Account`,
    );
  });

  it('says of the data storage the other org has left what a run from this machine took and the org has not counted, though the records fit', async () => {
    const world = await made();
    storageLeft = { Max: 5, Remaining: 5 };
    noteStorageSaid(TARGET_ORG_ID, 5);
    noteStorageBegun(TARGET_ORG_ID, 'another-run', 3);

    expect(await run(world, ...of(world, '--dry-run', '--accept-automation'))).toBe(0);

    expect(stdout).toMatch(
      /data storage: about [\d.]+ MB of the 5 MB DEV2 has left of 5 MB \(about 3 MB of it taken by what a run from this machine is still writing to DEV2, begun 1 minute\(s\) ago, which Salesforce has not counted yet\)/,
    );
  });

  it('says every refusal at once, a required field its configuration does not cover among them', async () => {
    // Run for real: the dry run stopped on the required field it was not
    // given a default for, and said its storage and what the org runs only
    // once a configuration covered it, a run later.
    const fields = describedFields({ personAccounts: true, multiCurrency: false });
    const world = await made({
      accounts: 650,
      perAccount: 10,
      target: {
        fields: {
          ...fields,
          Account: [
            ...(fields.Account ?? []),
            {
              name: 'Site_Code__c',
              type: 'string',
              createable: true,
              nillable: false,
              defaultedOnCreate: false,
              length: 20,
            },
          ],
        },
      },
    });
    storageLeft = { Max: 5, Remaining: 5 };

    const code = await run(world, ...of(world, '--dry-run', '--json'));

    expect(code).toBe(1);
    const answer = JSON.parse(stdout) as { refusalCodes?: string[]; refusals?: string[] };
    expect(answer.refusalCodes).toEqual(['LOAD_CONFIG', 'FROZEN_STORAGE_EXCEEDED']);
    expect(answer.refusals?.[0]).toContain('requiredFieldDefaults["Account.Site_Code__c"]');
    // Each field on a line of its own, as the person reads it against the org.
    expect(stderr).toMatch(
      / never silently excluded:\n- requiredFieldDefaults\["Account\.Site_Code__c"\]: [^\n]* \[LOAD_CONFIG\]\n/,
    );
    expect(stderr).toContain('a replay would be refused (FROZEN_STORAGE_EXCEEDED): ');
    expect(stderr).not.toContain('To replay it:');
  });

  it('sets up every record with the values the MCP server was given for what the other org requires, from the file it writes, once its refusal named them', async () => {
    const fields = describedFields({ personAccounts: true, multiCurrency: false });
    const required = { createable: true, nillable: false, defaultedOnCreate: false };
    const world = await made({
      target: {
        fields: {
          ...fields,
          Account: [
            ...(fields.Account ?? []),
            { name: 'Site_Code__c', type: 'string', length: 20, ...required },
          ],
          Contact: [
            ...(fields.Contact ?? []),
            {
              name: 'Desk__c',
              type: 'reference',
              referenceTo: ['Account'],
              length: 18,
              ...required,
            },
          ],
        },
      },
    });

    expect(await run(world, ...of(world, '--dry-run'))).toBe(1);
    expect(replayConfigWords({ target: 'DEV2' }, `${stdout}\n${stderr}`)).toContain(
      'with defaultValues: [{"object":"Account","field":"Site_Code__c","value":"…"}] and ' +
        'placeholders: [{"object":"Contact","field":"Desk__c","name":"…"}].',
    );

    const given: ReplayValues = {
      defaultValues: [{ object: 'Account', field: 'Site_Code__c', value: 'S-{n}' }],
      placeholders: [{ object: 'Contact', field: 'Desk__c', name: 'Unknown desk' }],
    };
    const handle = stampedId('mr', new Date());
    const launch = { handle, summary: summaryPathOf(runsDirOf(world.dir), handle) };
    const flags = replayValuesFlags(given, launch);
    await keepReplayValues(given, launch);
    expect(await run(world, ...of(world, '--dry-run', ...flags))).toBe(0);
    expect(await run(world, ...of(world, '--yes', ...flags))).toBe(0);

    const accounts = world.target.org.all('Account');
    const desk = accounts.find((account) => account.Name === 'Unknown desk');
    const replayed = accounts.filter((account) => account !== desk);
    expect(replayed.length).toBeGreaterThan(0);
    expect(replayed.map((account) => account.Site_Code__c)).toEqual(
      replayed.map((_, at) => `S-${at + 1}`),
    );
    const contacts = world.target.org.all('Contact');
    expect(contacts.length).toBeGreaterThan(0);
    expect(contacts.every((contact) => contact.Desk__c === desk?.Id)).toBe(true);
    // Taken back whole, the record the lookups were pointed at with the rest.
    expect(await run(world, ...of(world, '--remove', '--yes'))).toBe(0);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('refuses the replay itself past that storage before its question, nothing sent to be written: exit 1', async () => {
    const world = await made({ accounts: 650, perAccount: 10 });
    storageLeft = { Max: 5, Remaining: 5 };
    const handled = vi.spyOn(FrozenDatasetHandler.prototype, 'handle');

    const code = await run(world, ...of(world, '--yes'));

    expect(code).toBe(1);
    expect(handled.mock.calls.map(([message]) => (message as { type: string }).type)).toEqual([
      'frozen:load:preview',
    ]);
    expect(stdout).toContain('a replay would be refused (FROZEN_STORAGE_EXCEEDED): ');
    expect(stdout).toContain('Nothing written.');
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('refuses the values DataOps masked since and a person it erased, each until its own flag, in the dry run and the replay: exit 1', async () => {
    const world = await made({ spec: REACHABLE });
    const now = new Date(Date.now() + 60_000);
    await markDataChange(SOURCE_ORG_ID, { kind: 'masked', fields: ['Contact.Email'] }, { now });
    await markDataChange(SOURCE_ORG_ID, { kind: 'erased', objects: ['Contact'] }, { now });
    await markDataChange(TARGET_ORG_ID, { kind: 'erased', objects: ['Lead'] }, { now });
    interface Answer {
      refusalCodes?: string[];
      refused?: { code: string; message: string };
      replay?: { changedSince?: { maskedSince?: { fields: string[] } } };
    }

    expect(await run(world, ...of(world, '--dry-run', '--json'))).toBe(1);
    const dry = JSON.parse(stdout) as Answer;
    expect(dry.refusalCodes).toEqual(['REWIND_PREDATES_ERASURE']);
    expect(dry.replay?.changedSince?.maskedSince?.fields).toEqual(['Contact.Email']);
    expect(stderr).toContain(
      'a replay would be refused (REWIND_PREDATES_ERASURE): DataOps masked Contact.Email in ',
    );
    expect(stderr).toContain('give --accept-unmask and --accept-erased to sandforge checkpoint');
    expect(stderr).not.toContain('To replay it:');

    // One accepted says nothing of the other.
    expect(await run(world, ...of(world, '--yes', '--accept-unmask', '--json'))).toBe(1);
    const half = JSON.parse(stdout) as Answer;
    expect(half.refused?.code).toBe('REWIND_PREDATES_ERASURE');
    expect(half.refused?.message).not.toContain('--accept-unmask');
    expect(stderr).toContain('Nothing written.');
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });

    const accepted = ['--accept-unmask', '--accept-erased'];
    expect(await run(world, ...of(world, '--dry-run', ...accepted))).toBe(0);
    expect(stdout).toMatch(
      /as accepted, with the values from before DataOps masked .*: Contact\.Email/,
    );
    expect(stdout).toMatch(/as accepted, with what the checkpoint holds of a person .*: Contact/);
    expect(stdout).toMatch(/as accepted, .* of a person DataOps erased there on .*: Lead/);
    expect(stdout).toContain('--target DEV2 --accept-unmask --accept-erased');
    expect(await run(world, ...of(world, '--yes', ...accepted))).toBe(0);
    expect(held(world).contacts).toBeGreaterThan(0);

    // What it wrote is verified and taken back without a word of them.
    expect(await run(world, ...of(world, '--verify'))).toBe(0);
    expect(await run(world, ...of(world, '--remove', '--yes'))).toBe(0);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('refuses a masked replay whose classification no org gives until its objects are accepted by name, in the dry run and the replay: exit 1', async () => {
    const world = await made();
    refusesClassification = true;
    interface Answer {
      refusalCodes?: string[];
      refused?: { code: string; message: string };
    }
    const flag = '--accept-unread-classification';
    // It masks nothing: nothing is asked of either org.
    expect(await run(world, ...of(world, '--dry-run'))).toBe(0);

    expect(await run(world, ...of(world, '--dry-run', '--mask', '--json'))).toBe(1);
    expect((JSON.parse(stdout) as Answer).refusalCodes).toEqual(['CLASSIFICATION_UNREAD']);
    expect(stderr).toContain(
      'a replay would be refused (CLASSIFICATION_UNREAD): The checkpoint keeps no ' +
        'classification of these objects, and DEV2 did not say how it classifies in Setup the ' +
        'fields of Account, Contact (INSUFFICIENT_ACCESS: insufficient access rights on object ' +
        'id). This replay masks, and a field that classification alone names as personal would ' +
        'be written as the checkpoint holds it. Give the user SandForge connects to DEV2 as the ' +
        'permission View Setup and Configuration, then run again; or leave them out; or accept ' +
        `that such a field is written as the checkpoint holds it: ${flag} Account,Contact. ` +
        'Nothing was written.',
    );
    expect(stderr).not.toContain('To replay it:');

    // One accepted says nothing of the other.
    const half = ['--yes', '--mask', flag, 'Account', '--json'];
    expect(await run(world, ...of(world, ...half))).toBe(1);
    const refused = (JSON.parse(stdout) as Answer).refused;
    expect(refused?.code).toBe('CLASSIFICATION_UNREAD');
    expect(refused?.message).toContain(`${flag} Contact.`);
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });

    const accepted = ['--mask', flag, 'account,Contact'];
    expect(await run(world, ...of(world, '--dry-run', ...accepted))).toBe(0);
    expect(stdout).toContain('classification not read for Contact: masked by the detector alone');
    expect(stdout).toContain(`--target DEV2 --mask ${flag} account,Contact`);
    expect(await run(world, ...of(world, '--yes', ...accepted))).toBe(0);
    expect(held(world).contacts).toBeGreaterThan(0);

    // A verification and a removal ask nothing of it, and take no word for it.
    expect(await run(world, ...of(world, '--verify'))).toBe(0);
    expect(await run(world, ...of(world, '--remove', flag, 'Contact'))).toBe(2);
  });

  it('says to an environment’s reader the key of its file that accepts the objects no org says the classification of', async () => {
    const world = await made();
    refusesClassification = true;
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env plan');

    expect(await run(world, ...of(world, '--dry-run', '--mask'))).toBe(1);

    expect(stdout).toContain(
      'or accept that such a field is written as the checkpoint holds it: ' +
        'accept: { unreadClassification: [Account, Contact] } in the resource. Nothing was written.',
    );
    expect(stdout).not.toContain('--accept-unread-classification');
  });

  it('replays without what DataOps masked since by the ways its refusal names: masked, or its object left out', async () => {
    const world = await made({ spec: REACHABLE });
    await markDataChange(
      SOURCE_ORG_ID,
      { kind: 'masked', fields: ['Contact.Email'] },
      { now: new Date(Date.now() + 60_000) },
    );

    expect(await run(world, ...of(world, '--dry-run'))).toBe(1);
    expect(stdout).toContain('or replay it masked (--mask)');
    expect(stdout).toContain('or leave Contact out (--exclude-object Contact)');
    expect(await run(world, ...of(world, '--dry-run', '--mask'))).toBe(0);
    expect(await run(world, ...of(world, '--dry-run', '--exclude-object', 'Contact'))).toBe(0);
  });

  it('says to an environment’s reader the keys of its file that accept what DataOps changed since, or go without it, and through the MCP server that a person applies them', async () => {
    const world = await made({ spec: REACHABLE });
    const now = new Date(Date.now() + 60_000);
    await markDataChange(SOURCE_ORG_ID, { kind: 'masked', fields: ['Contact.Email'] }, { now });

    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env plan');
    expect(await run(world, ...of(world, '--dry-run'))).toBe(1);
    expect(stdout).toContain(
      'Replay refused; accept it in the file, reviewed (accept: { unmask: true } on this ' +
        'resource), to replay it all the same; or replay it masked (mask: true); or leave ' +
        'Contact out (excludeObjects: [Contact]). Nothing was written.',
    );
    expect(stdout).not.toContain('--accept-unmask');

    await markDataChange(SOURCE_ORG_ID, { kind: 'erased', objects: ['Contact'] }, { now });
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env apply, relayed by sandforge mcp');
    expect(await run(world, ...of(world, '--yes'))).toBe(1);
    expect(stdout).toContain(
      'accept it in the file, reviewed (accept: { unmask: true, erased: true } on this ' +
        'resource), which a person applies on a terminal, the MCP server never, to replay it ' +
        'all the same. Nothing was written.',
    );
    expect(held(world)).toEqual({ accounts: 0, contacts: 0 });
  });

  it('gives the line that replays it with every flag that changes what it does, which typed again asks what the dry run asked', async () => {
    // Run for real: the line left --replay-config out, and typed as it was
    // given it failed on the required field the configuration covered.
    const world = await made();
    const config = join(world.dir, 'replay-config.json');
    writeFileSync(
      config,
      JSON.stringify({ requiredFieldDefaults: { 'Account.Site': 'replayed' } }),
    );
    const owners = join(world.dir, 'owners.json');
    writeFileSync(owners, JSON.stringify({ [idOf('005', 1)]: REPLAYING_USER }));
    const asked = [
      '--objects',
      'Account,Contact',
      '--owner-map',
      owners,
      '--keep-contact-points',
      '--replay-config',
      config,
      '--mute-automation',
      '--accept-automation',
      '--accept-emails',
      '--accept-unmask',
      '--accept-erased',
      '--accept-staging',
      '--again',
      '--max-records',
      '9',
    ];

    expect(await run(world, ...of(world, '--dry-run', ...asked))).toBe(0);

    const given = /^To replay it: (.*)$/m.exec(stdout)?.[1] ?? '';
    const prefix = 'pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts ';
    expect(given.startsWith(prefix)).toBe(true);
    const typed = parseArgs(argv(...wordsOf(given.slice(prefix.length))));
    const dry = parseArgs(argv(...of(world, '--dry-run', ...asked)));
    if (typed.command !== 'replay' || dry.command !== 'replay') throw new Error('not a replay');
    expect({ ...typed.replay, action: 'dryRun' }).toEqual(dry.replay);
  });

  it('gives a path of Windows in double quotes on Windows, which cmd.exe reads whole as PowerShell does, and in single quotes elsewhere, its backslashes and spaces kept', () => {
    const file = 'C:\\Users\\dev one\\Downloads\\before uat.sfcheckpoint';
    onPlatform('win32', () => {
      expect(replayFileCommandOf(file, 'DEV2')).toBe(
        `${commandOf('checkpoint')} replay --file "${file}" --target DEV2`,
      );
    });
    for (const path of [
      'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\owners.json',
      'C:\\Users\\dev one\\replay-config.json',
    ]) {
      onPlatform('win32', () => expect(typedWord(path)).toBe(`"${path}"`));
      onPlatform('linux', () => expect(typedWord(path)).toBe(`'${path}'`));
      expect(wordsOf(`--owner-map ${typedWord(path)} --again`)).toEqual([
        '--owner-map',
        path,
        '--again',
      ]);
    }
  });

  it('hands on the checkpoint it takes first, its days and the objects it leaves out, as the dry run was given them', () => {
    const dry = parseArgs(
      argv(
        'replay',
        '--checkpoint',
        'ck-20261110-091400-a1b2',
        '--target',
        'DEV2',
        '--dry-run',
        '--checkpoint-first',
        '--checkpoint-keep-days',
        '3',
        '--checkpoint-exclude-object',
        'Task',
        '--checkpoint-exclude-object',
        'Event',
      ),
    );
    if (dry.command !== 'replay') throw new Error('not a replay');

    const typed = parseArgs(
      argv(
        ...`replay --checkpoint ck-20261110-091400-a1b2 --target DEV2${replayFlagsOf(dry.replay)}`
          .trim()
          .split(' '),
      ),
    );

    if (typed.command !== 'replay') throw new Error('not a replay');
    expect(typed.replay.checkpointFirst).toEqual({ keepDays: 3, excluded: ['Task', 'Event'] });
    expect({ ...typed.replay, action: 'dryRun' }).toEqual(dry.replay);
  });
});

/** The org's Automated Process user, who writes what a duplicate rule reports. */
const AUTOMATED = idOf('005', 90);
/** An account the other org held before any replay, which the replayed one resembles. */
const HELD_ACCOUNT = idOf('001', 900);

/**
 * The other org with a duplicate rule that alerts on accounts, as one did
 * live: each account the replay creates that resembles one the org held is
 * reported with it, in a set and an item for each, written by the org's
 * Automated Process user within the second of the save. The org deletes an
 * item with its record, and a set's items with the set.
 */
async function withAlertRule(): Promise<ReplayWorld> {
  const world = await made({
    accounts: 1,
    perAccount: 0,
    target: {
      children: {
        Account: [{ childSObject: 'DuplicateRecordItem', field: 'RecordId', cascadeDelete: true }],
        DuplicateRecordSet: [
          {
            childSObject: 'DuplicateRecordItem',
            field: 'DuplicateRecordSetId',
            cascadeDelete: true,
          },
        ],
      },
    },
  });
  const { target } = world;
  const written = (name: string, type = 'datetime'): ReplayField => ({
    name,
    type,
    createable: false,
    nillable: true,
    defaultedOnCreate: true,
  });
  const audit = [
    written('CreatedById', 'reference'),
    written('CreatedDate'),
    written('LastModifiedById', 'reference'),
    written('LastModifiedDate'),
  ];
  target
    .withObject('DuplicateRecordSet', audit, { deletable: true })
    .withObject(
      'DuplicateRecordItem',
      [...audit, written('RecordId', 'reference'), written('DuplicateRecordSetId', 'reference')],
      { deletable: true },
    );
  target.addUser({ id: AUTOMATED, username: 'autoproc@example.com', userType: 'AutomatedProcess' });
  target.hold('Account', {
    Id: HELD_ACCOUNT,
    Name: 'SFENV held 1',
    CreatedDate: '2026-10-07T09:00:00.000+0000',
    LastModifiedDate: '2026-10-07T09:00:00.000+0000',
  });
  const create = target.org.create.bind(target.org);
  let sets = 0;
  vi.spyOn(target.org, 'create').mockImplementation(async (objectApiName, records) => {
    const answer = await create(objectApiName, records);
    if (objectApiName !== 'Account') return answer;
    for (const outcome of answer as Array<{ id?: string; success: boolean }>) {
      if (!outcome.success || outcome.id === undefined) continue;
      const set = idOf('0GK', ++sets);
      const by = { CreatedById: AUTOMATED, LastModifiedById: AUTOMATED };
      target.org.add('DuplicateRecordSet', { Id: set, ...by });
      target.org.add('DuplicateRecordItem', {
        Id: idOf('0GL', 2 * sets - 1),
        DuplicateRecordSetId: set,
        RecordId: outcome.id,
        ...by,
      });
      target.org.add('DuplicateRecordItem', {
        Id: idOf('0GL', 2 * sets),
        DuplicateRecordSetId: set,
        RecordId: HELD_ACCOUNT,
        ...by,
      });
    }
    return answer;
  });
  return world;
}

/** What the other org holds of the duplicate rules' reports, and of its accounts. */
function reports(world: ReplayWorld): { sets: number; items: number; accounts: string[] } {
  return {
    sets: world.target.org.all('DuplicateRecordSet').length,
    items: world.target.org.all('DuplicateRecordItem').length,
    accounts: world.target.org.all('Account').map((row) => String(row.Id)),
  };
}

describe('sandforge checkpoint replay --remove, what the other org’s duplicate rules made', () => {
  it('takes back the set a rule that alerts made of a replayed account and one the org held, with both items, the org’s account kept', async () => {
    // Run for real: the replay's account met an account the org held under a
    // rule that alerts; its removal deleted the account, and its item with it,
    // and left the set and the held account's item, which nothing named.
    const world = await withAlertRule();
    expect(await run(world, ...of(world, '--yes'))).toBe(0);
    expect(reports(world)).toMatchObject({ sets: 1, items: 2 });

    expect(await run(world, ...of(world, '--remove', '--preview'))).toBe(0);
    expect(stdout).toContain('DuplicateRecordSet: 1 to delete of 1');

    expect(await run(world, ...of(world, '--remove', '--yes'))).toBe(0);

    expect(reports(world)).toEqual({ sets: 0, items: 0, accounts: [HELD_ACCOUNT] });
    expect(stdout).toContain('DuplicateRecordSet: 1 deleted of 1');
    expect(stdout).toContain('removal: SUCCESS');
  });

  it('names no flag in what its removal says that its own line does not read, and hands those it names to the removal', async () => {
    // Run for real: the preview of a replay's sweep said its item made late
    // was taken by --sweep-late, which the replay's line refused, exit 2.
    const world = await withAlertRule();
    expect(await run(world, ...of(world, '--yes'))).toBe(0);
    let said = '';
    for (const line of [
      of(world, '--remove', '--preview', '--sweep'),
      of(world, '--remove', '--sweep-list'),
      of(world, '--remove', '--preview'),
    ]) {
      await run(world, ...line);
      said += stdout + stderr;
    }
    expect(said).toContain('--sweep-late deletes them');

    // `--help`, which a refusal names, is read by every line and runs nothing.
    const named = [...new Set(said.match(/--[a-z][a-z-]*/g) ?? [])].filter(
      (flag) => flag !== '--help',
    );
    const readByRemoval = (flag: string): boolean =>
      [[flag], ['--sweep', flag], ['--sweep-list', flag]].some((beside) => {
        exited = undefined;
        try {
          parseArgs(argv(...of(world, '--remove', ...beside)));
        } catch {
          // `process.exit` throws so the parse stops where it would.
        }
        return exited === undefined;
      });
    expect(named.filter((flag) => !readByRemoval(flag))).toEqual([]);

    const handled = vi.spyOn(FrozenDatasetHandler.prototype, 'handle');
    expect(
      await run(
        world,
        ...of(world, '--remove', '--sweep', '--sweep-late', '--sweep-untied', '--yes'),
      ),
    ).toBe(0);
    const removal = handled.mock.calls
      .map(([message]) => message as unknown as { type: string; payload: Record<string, unknown> })
      .find((message) => message.type === 'frozen:remove');
    expect(removal?.payload).toMatchObject({ sweep: true, sweepLate: true, sweepUntied: true });
    expect(reports(world)).toEqual({ sets: 0, items: 0, accounts: [HELD_ACCOUNT] });
  });
});

describe('sandforge checkpoint replay --file', () => {
  it('replays a file a teammate sent, with its key, its org never asked, its checkpoint kept apart', async () => {
    const world = await made();
    const { file, key } = await exportedOf(world);
    vi.stubEnv('D8_KEY', archiveKeyText(key));
    expect((await world.store.delete(world.checkpoint.checkpointId)).outcome).toBe('deleted');

    const code = await run(
      world,
      'replay',
      '--file',
      file,
      '--key-env',
      'D8_KEY',
      '--target',
      'DEV2',
      '--dry-run',
    );

    expect(stderr).toBe('');
    expect(code).toBe(0);
    expect(stdout).toContain('would create copies of 9');
    expect(readdirSync(join(world.dir, 'checkpoints', '.received'))).toContain(SOURCE_ORG_ID);
    expect(vi.mocked(loadOrg).mock.calls).toEqual([['DEV2']]);
  });

  it('reads a checkpoint kept here and received back as a file as one, by its id', async () => {
    const world = await made();
    const { file, key } = await exportedOf(world);
    vi.stubEnv('D8_KEY', archiveKeyText(key));
    const line = ['replay', '--file', file, '--key-env', 'D8_KEY', '--target', 'DEV2'];
    expect(await run(world, ...line, '--dry-run')).toBe(0);

    expect(await run(world, ...of(world, '--dry-run'))).toBe(0);

    expect(stdout).toContain('would create copies of 9');
  });

  it('refuses a wrong key before anything is kept: exit 1', async () => {
    const world = await made();
    const { file } = await exportedOf(world);
    const other = await exportedOf(world);
    vi.stubEnv('D8_KEY', archiveKeyText(other.key));

    const code = await run(
      world,
      'replay',
      '--file',
      file,
      '--key-env',
      'D8_KEY',
      '--target',
      'DEV2',
      '--dry-run',
    );

    expect(code).toBe(1);
    expect(stderr).toContain('IMPORT_KEY');
    expect(existsSync(join(world.dir, 'checkpoints', '.received', SOURCE_ORG_ID))).toBe(false);
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('refuses the file of a Partial Copy unmasked before its key is read, and replays it masked', async () => {
    const world = await made({ org: { dataStorageMaxMB: 5_120 } });
    const { file, key } = await exportedOf(world);

    const refused = await run(
      world,
      'replay',
      '--file',
      file,
      '--key-env',
      'UNSET_KEY',
      '--target',
      'DEV2',
      '--dry-run',
    );
    expect(refused).toBe(1);
    expect(stderr).toContain('REPLAY_REAL_DATA');
    expect(stderr).toContain('--mask');

    vi.stubEnv('D8_KEY', archiveKeyText(key));
    expect(
      await run(
        world,
        'replay',
        '--file',
        file,
        '--key-env',
        'D8_KEY',
        '--target',
        'DEV2',
        '--mask',
        '--dry-run',
      ),
    ).toBe(0);
  });

  it('replays the file SandForge 1.80 exported, without its annex, and says what a replay without it gives', async () => {
    const world = await made();
    const { file, key } = world.fileOf180();
    vi.stubEnv('D8_KEY', archiveKeyText(key));

    const code = await run(
      world,
      'replay',
      '--file',
      file,
      '--key-env',
      'D8_KEY',
      '--target',
      'DEV2',
      '--dry-run',
      '--json',
    );

    expect(code).toBe(0);
    const answer = JSON.parse(stdout) as {
      checkpoint: { annex: boolean };
      replay: { degraded: string[] };
    };
    expect(answer.checkpoint.annex).toBe(false);
    expect(answer.replay.degraded).toEqual(['recordTypes', 'users', 'queues', 'standardPricebook']);
  });
});

describe('replayRefusalOf', () => {
  /** What `path`, under the extension's `src/`, says. */
  const source = (path: string): string =>
    readFileSync(join(__dirname, '..', 'src', ...path.split('/')), 'utf8');

  /** What a preview of a replay answers that is no refusal of it, each with where it is said. */
  const NOT_REFUSALS: Readonly<Record<string, string>> = {
    LOAD_CONFIG: 'its configuration’s gaps: read among the refusals by the dry run itself',
    TIMEOUT: 'a read that did not end: a failure, under error',
    INVALID_PAYLOAD: 'a request of another shape: a failure, under error',
    RULES_MISSING: 'an extraction’s alone: a replay reads no rules',
    SALT_MISSING: 'an extraction’s alone: a replay reads no salt',
    BUDGET_EXCEEDED: 'a selection’s alone: a replay selects nothing',
    MAX_RECORDS: 'a load’s alone: a dry run reads it from its plan, among its refusals',
  };

  /** The codes the handler answers a replay's preview with, as its own source names them. */
  const answered = (): string[] => {
    const handler = source('bridge/handlers/FrozenDatasetHandler.ts');
    const coded = handler.slice(
      handler.indexOf('private errorCodeFor('),
      handler.indexOf('private errorDetailOf('),
    );
    const literals = (text: string, pattern: RegExp): string[] =>
      [...text.matchAll(pattern)].map((match) => match[1]);
    const codes = [
      ...literals(coded, /return '([A-Z_]+)'/g),
      ...literals(coded, /return ([A-Z][A-Z_]+);/g),
      ...literals(handler, /new ReplayRefused\(\s*'([A-Z_]+)'/g),
      // What refuses a replay from its checkpoint, its owners and its erasures.
      ...literals(
        source('modules/checkpoint/replay/replaySourceGuard.ts'),
        /^\s*\|?\s*'((?:REPLAY|CHECKPOINT)_[A-Z_]+)'/gm,
      ),
      ...literals(source('modules/checkpoint/replay/checkpointToDataset.ts'), /code: '([A-Z_]+)'/g),
      ...literals(source('modules/checkpoint/replay/replayPredates.ts'), /code: '([A-Z_]+)'/g),
    ];
    return [...new Set(codes)].sort();
  };

  it('knows each error of the handler that answers under its own code', () => {
    const handler = source('bridge/handlers/FrozenDatasetHandler.ts');
    const coded = handler.slice(
      handler.indexOf('private errorCodeFor('),
      handler.indexOf('private errorDetailOf('),
    );
    const own = [...coded.matchAll(/if \(([^{};]*?)\)\s*\{?\s*return err\.code;/g)].flatMap(
      (match) => [...match[1].matchAll(/err instanceof (\w+)/g)].map((named) => named[1]),
    );

    expect(own).toEqual([
      // Of a selection, and of a dataset read from its folder: a replay does neither.
      'SelectionRefusedError',
      'DatasetIncompleteError',
      // A load's before it writes, which `refusedFirstOf` reads: no preview answers it.
      'FrozenEarlierLoadOpenError',
      // Of a load its own file stopped, once it writes: a run's error, no refusal of a preview.
      'LoadLineRefusedError',
      // The replay's own, each of its codes read below.
      'ReplayRefused',
    ]);
  });

  it('reads as a refusal every code a replay’s preview is refused under, none left for its line alone', () => {
    const codes = answered();
    // The list is read whole: a refusal of each of its sources is in it.
    expect(codes).toEqual(
      expect.arrayContaining([
        'GUARD_REFUSED',
        'REPLACE_LEAVES_RECORDS',
        'REPLAY_NO_PILOT',
        'REPLAY_STAGING_UNCONFIRMED',
        'REPLAY_TOO_MANY',
        'OWNER_MAP_INACTIVE',
        'REWIND_PREDATES_ERASURE',
      ]),
    );

    const unread = codes.filter(
      (code) =>
        !(code in NOT_REFUSALS) &&
        replayRefusalOf({
          type: 'frozen:load:preview:error',
          payload: { code, message: 'why' },
        })?.code !== code,
    );

    expect(unread).toEqual([]);
    for (const code of Object.keys(NOT_REFUSALS)) {
      expect(codes, `${code} is answered no more`).toContain(code);
      expect(
        replayRefusalOf({ type: 'frozen:load:preview:error', payload: { code, message: 'why' } }),
      ).toBeUndefined();
    }
  });

  it('reads no refusal in an answer that is no error, nor in an error of no code', () => {
    const payload = { code: 'REPLACE_LEAVES_RECORDS', message: 'why' };
    expect(replayRefusalOf({ type: 'frozen:load:preview:response', payload })).toBeUndefined();
    expect(
      replayRefusalOf({ type: 'frozen:load:preview:error', payload: { message: 'why' } }),
    ).toBeUndefined();
  });
});

describe('replayWords', () => {
  it('says in a replay’s words what the Frozen handler words for a load, by its code', () => {
    const said = (code: string, message: string, payload: Record<string, unknown> = {}) =>
      replayWords(code, message, 'DEV2', payload);

    const tooMany = loadRecordsRefusal(12, 9) ?? '';
    // A bound someone typed says nothing of a change: none is known.
    expect(said('MAX_RECORDS', tooMany)).toBe(
      'This replay would create 12 record(s), more than the 9 it may: nothing was written. Its ' +
        'dry run counts them per object: to create them all, give a bound that holds them ' +
        '(--max-records).',
    );
    // As many as its dry run counted: the bound alone was too low.
    expect(said('MAX_RECORDS', tooMany, { countedBefore: 12 })).toBe(said('MAX_RECORDS', tooMany));
    expect(said('MAX_RECORDS', tooMany, { countedBefore: 8 })).toBe(
      'This replay would create 12 record(s), more than the 8 its dry run counted: nothing was ' +
        "written. The checkpoint's records or DEV2 changed since: run its dry run again, and " +
        'replay with the count it gives (--max-records).',
    );
    expect(
      said(
        'JOB_UNDERWAY',
        'Bulk API job 750000000000001AAA, of 900 Contact row(s), has not ended in the org: ' +
          'start the removal of the load again once it has, which deletes what it wrote. Nothing was deleted.',
      ),
    ).toBe(
      'Bulk API job 750000000000001AAA, of 900 Contact row(s), has not ended in the org: ' +
        'start the removal of the replay again once it has, which deletes what it wrote. Nothing was deleted.',
    );
    expect(
      said(
        'TARGET_REFRESHED',
        'The target org was refreshed after the last load: the refresh deleted the records that ' +
          'load wrote. Load the dataset again, then verify.',
      ),
    ).toBe(
      'DEV2 was refreshed after the last replay: the refresh deleted the records it created. ' +
        'Replay the checkpoint again, then verify.',
    );
    expect(
      said(
        'LOAD_REMOVED',
        'The removal of 2026-11-14T10:00:00.000Z deleted part of the records the last load ' +
          'created and left 2 in the org: a verification would read the ones it deleted as ' +
          'missing. Delete what is left, or reload the dataset, which deletes or finds it again; ' +
          'then verify.',
        { left: 2 },
      ),
    ).toBe(
      'The removal of 2026-11-14T10:00:00.000Z deleted part of the records the last replay ' +
        'created and left 2 in DEV2: a verification would read the ones it deleted as missing. ' +
        'Delete what is left (--remove), or replay again (--again), which deletes or finds it ' +
        'again; then verify.',
    );
    expect(said('LOAD_STOPPED', 'The last load stopped part way … Reload the dataset')).toContain(
      'Replay it again (--again), which deletes or finds again what the stopped replay wrote, or ' +
        'delete it (--remove); then verify.',
    );
    expect(
      said(
        'REPLACE_LEAVES_RECORDS',
        'A removal of the loads this reload replaces would leave 3 of their records in the ' +
          'org — Contact (3: changed since): loaded again, the dataset would stand beside ' +
          'them, and the reload would delete what was changed since, and what stays under ' +
          `them along with them. Nothing was written. ${RELOAD_WAYS_OUT.leaveThem} ` +
          RELOAD_WAYS_OUT.takeThem,
      ),
    ).toBe(
      'Deleting what the replays before created in DEV2 would leave 3 of their records there — ' +
        "Contact (3: changed since): replayed again, the checkpoint's records would stand beside " +
        "them. Nothing was written. To delete nothing of anyone's, delete the records of the " +
        'replay but these (--remove), which leaves them with what was changed and added since, ' +
        "then replay without --again: the checkpoint's records stand beside them. Or delete " +
        'them with the others first (--remove --include-changed deletes too what was changed ' +
        'since, and what was added under it since, whoever changed or made it), then replay it ' +
        'again.',
    );
    // An environment's line takes none of the replay's flags.
    vi.stubEnv('SANDFORGE_RELAYED_BY', 'sandforge env plan');
    expect(
      said(
        'REPLACE_LEAVES_RECORDS',
        'A removal of the loads this reload replaces would leave 3 of their records in the ' +
          'org — Contact (3: changed since): loaded again, the dataset would stand beside them.',
      ),
    ).toContain(
      "Nothing was written. To delete nothing of anyone's, give the resource another name in " +
        'the file, wherever the file names it, then apply: what it wrote is deleted but for ' +
        'these records, which stay with what was changed and added since, and it is created ' +
        `beside them. Or delete what the environment created first (${commandOf('env')} destroy ` +
        '--include-changed deletes too what was changed since, and what was added under it ' +
        'since, whoever changed or made it), then apply.',
    );
    vi.unstubAllEnvs();
    expect(
      said('GUARD_REFUSED', 'Refusing frozen-dataset load on production org x: …', {
        guard: 'non-sandbox',
        tier: 'production',
      }),
    ).toBe(
      'A replay goes into a sandbox, a scratch org or a Developer Edition org, never into a ' +
        'production org nor a sandbox marked Staging, which hold real data: DEV2 is a ' +
        'production org. Nothing was read or written.',
    );
    // What no code tells keeps its words, but for the dataset it names.
    expect(said('LOAD_ERROR', 'Not written: the dataset holds no value')).toBe(
      'Not written: the checkpoint holds no value',
    );
    expect(said('LOAD_ERROR', 'The org answered 503')).toBe('The org answered 503');
  });
});

describe('sandforge checkpoint replays', () => {
  it('lists each replay with what it left in the other org, no org reached', async () => {
    const world = await made();
    expect(await run(world, ...of(world, '--yes'))).toBe(0);
    vi.mocked(loadOrg).mockClear();

    expect(await run(world, 'replays', '--json')).toBe(0);

    expect(JSON.parse(stdout)).toEqual([
      expect.objectContaining({
        checkpointId: world.checkpoint.checkpointId,
        checkpointName: 'Before UAT',
        sourceOrganizationId: SOURCE_ORG_ID,
        target: { organizationId: TARGET_ORG_ID, name: 'DEV2' },
        inPlace: 9,
        inPlaceByObject: [
          { objectApiName: 'Account', records: 3 },
          { objectApiName: 'Contact', records: 6 },
        ],
        removeWith:
          'pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts replay --checkpoint ' +
          `${world.checkpoint.checkpointId} --target DEV2 --remove`,
      }),
    ]);
    expect(loadOrg).not.toHaveBeenCalled();

    expect(await run(world, 'replays', '--target', 'OTHER')).toBe(0);
    expect(stdout).toContain('No replay into OTHER is kept');
  });
});

describe('sandforge checkpoint delete', () => {
  it('names the replays of the checkpoint still in place, which its deletion leaves removable', async () => {
    const world = await made();
    expect(await run(world, ...of(world, '--yes'))).toBe(0);

    const code = await run(
      world,
      'delete',
      '--org',
      'DEV1',
      '--checkpoint',
      world.checkpoint.checkpointId,
      '--yes',
      '--json',
    );

    expect(code).toBe(0);
    expect(stderr).toContain('A replay of it is still in place: 9 records in DEV2.');
    expect(JSON.parse(stdout)).toMatchObject({
      deleted: [world.checkpoint.checkpointId],
      replaysInPlace: [
        {
          checkpointId: world.checkpoint.checkpointId,
          target: { organizationId: TARGET_ORG_ID, name: 'DEV2' },
          inPlace: 9,
        },
      ],
    });
  });
});
