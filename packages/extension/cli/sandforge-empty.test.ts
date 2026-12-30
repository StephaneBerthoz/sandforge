import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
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
import type {
  DataOpsEmptyRunResult,
  DataOpsEmptyUndoResult,
  ForgeTargetAutomation,
} from '@sandforge/shared';

import { commandOf } from './invocation.js';
import { defaultBackupStoreOf } from './backupStore.js';
import { fileConfigStore } from './fileConfigStore.js';
import { openMasking } from '../src/test/openMasking.js';
import { createPanelHost, orgFromIdentity } from './panelHost.js';
import type { PanelHost, PanelHostOptions, PanelHostWiring, PanelRequest } from './panelHost.js';
import {
  emptyExitCode,
  helpText,
  main,
  parseArgs,
  previewLines,
  refusalWords,
  runIdOf,
  runLines,
  type EmptyPreviewAnswer,
} from './sandforge-empty.js';
import type { DataOpsEmptyHandler } from '../src/bridge/handlers/DataOpsEmptyHandler.js';
import { getJsforceConnection } from '../src/core/connection/ConnectionHelper.js';
import { AuditTrailStore } from '../src/modules/audit/auditTrail.js';
import { organizationKey } from '../src/modules/checkpoint/OrgCheckpointStore.js';
import { STAGING_FILE, keepStagingMark } from '../src/modules/checkpoint/stagingMarks.js';
import { auditTrailFolderOf, diskAuditTrail } from '../src/modules/audit/diskAuditTrail.js';
import { JOURNAL_FILE } from '../src/modules/dataops/empty/emptyJournal.js';
import { ASSIGN_RIGHT_SOQL, NO_ASSIGN_RIGHT } from '../src/modules/forge/AutomationMuteLease.js';
import { storageWrittenDirOf } from '../src/modules/forge/storageWritten.js';
import { JOBS_SETTLED_FOLDER } from '../src/modules/sync/settledJobs.js';
import {
  EMPTY_ORG_ID,
  MemoryEmptyOrg,
  SALES,
  emptySalesSpecs,
  relatedContactsSpecs,
  fakeId,
} from '../src/test/memoryEmptyOrg.js';

vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/*
 * The command line of an emptying run whole, through the extension's own host
 * (`panelHost.ts`): DataOps Cleanup's handler answers it, with its journals
 * and the org's lock in folders of the test's own, on the memory org that
 * deletes, cascades and keeps a recycle bin as the platform does. Only what
 * reaches past this machine is stood in for: the `sf` CLI's session and the
 * identity query of a connection (the host's `connect`), the org itself, and
 * the read of what it runs.
 */

/** What the org runs as records go: nothing, unless a test says otherwise. */
function nothingFires(objects: readonly string[]): ForgeTargetAutomation {
  return {
    objectsRead: [...objects],
    objects: [],
    unread: [],
    conditionsNotRead: 0,
    conditionsBound: 0,
    requests: 0,
  };
}

interface Harness {
  org: MemoryEmptyOrg;
  dir: string;
  journalRoot: string;
  /** The aliases the command connected, in order: what reached past this machine. */
  connected: string[];
  /** The requests the command sent the handler, in order. */
  sent: PanelRequest[];
  /** The data storage a sandbox's `/limits` give, in MB: what a test changes between runs. */
  storage: { mb: number };
  run: (...args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
}

const dirs: string[] = [];

beforeEach(() => {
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
    org?: MemoryEmptyOrg;
    /** The registry has the org as a production one, as connecting an Enterprise Edition registers it. */
    registeredProduction?: boolean;
    automation?: (objects: readonly string[]) => ForgeTargetAutomation;
    /** What a request becomes on its way to the handler. */
    sending?: (request: PanelRequest) => PanelRequest;
    /** The requests connecting the org sent it, as the host counts them. */
    connecting?: number;
    /**
     * The org connects as a sandbox, whose `/limits` give this data storage:
     * a scratch org's 500 MB, a Partial Copy's 5,120.
     */
    sandboxStorageMB?: number;
  } = {},
): Harness {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-empty-cli-'));
  dirs.push(dir);
  const journalRoot = join(dir, 'empty');
  const org = options.org ?? new MemoryEmptyOrg(emptySalesSpecs());
  const connected: string[] = [];
  const sent: PanelRequest[] = [];
  const storage = { mb: options.sandboxStorageMB ?? 0 };
  vi.mocked(getJsforceConnection).mockResolvedValue(
    (options.sandboxStorageMB === undefined
      ? {}
      : {
          request: async (request: { url: string }) =>
            request.url === '/limits'
              ? { DataStorageMB: { Max: storage.mb, Remaining: storage.mb } }
              : {},
        }) as never,
  );

  // The product's host, but for its `connect` and the org its handler reaches.
  const createHost = (hostOptions: PanelHostOptions): PanelHost => {
    let wiring: PanelHostWiring | undefined;
    const host = createPanelHost({
      ...hostOptions,
      compose: (built) => {
        hostOptions.compose?.(built);
        wiring = built;
        const empty = (built.handlers as unknown as { emptyHandler: DataOpsEmptyHandler })
          .emptyHandler;
        empty.setOrgOf(() => org);
        const reads = options.automation ?? nothingFires;
        empty.setTargetAutomation({
          read: (_orgId: string, objects: readonly string[]) => Promise.resolve(reads(objects)),
        });
        empty.setMuteLeases({ dir: join(dir, 'leases') });
      },
    });
    return {
      get posted() {
        return host.posted;
      },
      connectingRequests: () => (host.connectingRequests?.() ?? 0) + (options.connecting ?? 0),
      request: (request) => {
        const sending = options.sending?.(request) ?? request;
        sent.push(sending);
        return host.request(sending);
      },
      connect: async (alias) => {
        connected.push(alias);
        const session = {
          alias,
          username: 'tester@example.com',
          instanceUrl: 'https://example.my.salesforce.com',
          accessToken: 'not-a-token',
        };
        const registered = orgFromIdentity(session, {
          userId: fakeId('005', 1),
          username: session.username,
          displayName: 'Tester',
          orgId: EMPTY_ORG_ID,
          orgName: 'Example',
          orgType:
            options.registeredProduction || options.sandboxStorageMB !== undefined
              ? 'Enterprise Edition'
              : 'Developer Edition',
          isSandbox: options.sandboxStorageMB !== undefined,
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

  const run = async (...args: string[]) => {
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
      await main(['node', 'sandforge-empty.ts', ...args], {
        createHost,
        locksDir: join(dir, 'locks'),
        journalRoot,
        checkpointRoot: join(dir, 'checkpoints'),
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

  return { org, dir, journalRoot, connected, sent, run, storage };
}

/**
 * The sales org with objects that hold no record beside it, as most of a
 * whole org's are, and a contact under no account the org refuses to delete.
 */
function withEmptyObjects(): MemoryEmptyOrg {
  const org = new MemoryEmptyOrg([
    ...emptySalesSpecs(),
    { name: 'Idea' },
    { name: 'Macro' },
    { name: 'QuickText' },
  ]);
  org.memory.refuse.set(SALES.contactAlone, 'held for good');
  return org;
}

/** The runs whose journals the command kept, by id. */
function journals(h: Harness): string[] {
  if (!existsSync(h.journalRoot)) return [];
  return readdirSync(h.journalRoot).flatMap((org) => readdirSync(join(h.journalRoot, org)));
}

describe('sandforge-empty: the line', () => {
  it('refuses, exit 1, a line with neither --dry-run nor --yes, before any org is reached', async () => {
    const h = harness();

    const { code, stdout, stderr } = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Contact',
      '--json',
    );

    expect(code).toBe(1);
    expect(stderr).toContain('refused (NOT_CONFIRMED)');
    expect(stderr).toContain('add --dry-run to read what it would delete, or --yes');
    expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'NOT_CONFIRMED' } });
    expect(h.connected).toEqual([]);
  });

  it('refuses, exit 1, an undo with neither --dry-run nor --yes, before any org is reached', async () => {
    const h = harness();

    const { code, stderr } = await h.run('--target', 'DEV', '--undo', 'em-20261113-101500-ab12');

    expect(code).toBe(1);
    expect(stderr).toContain(
      'add --dry-run to read what it would bring back, or --yes to undo the emptying',
    );
    expect(h.connected).toEqual([]);
  });

  it.each([
    [['--org', 'DEV', '--dry-run']],
    [['--objects', 'Contact', '--org', 'DEV', '--dry-run']],
    [['--org=DEV', '--dry-run']],
    [['--whole-org', 'DEV', '--yes']],
  ])(
    'refuses, exit 2, %j naming --target for the org and --whole-org for all of it',
    async (line) => {
      // `empty --org DEV` said '"DEV" is not read: a value goes after the flag it
      // is for', and the line a reader made of it, `--target DEV --org --yes`,
      // emptied every object of DEV.
      const h = harness();

      const { code, stderr } = await h.run(...line);

      expect(code).toBe(2);
      expect(stderr).toContain(
        `takes no alias: sandforge empty names its org with --target DEV, and what it empties ` +
          'with --objects <A,B>, or every object with --whole-org. Nothing was run.',
      );
      expect(stderr).not.toContain('a value goes after the flag');
      expect(stderr).not.toContain('it is on when given');
      expect(h.connected).toEqual([]);
    },
  );

  it('reads --whole-org as the whole org, --org as its older name', () => {
    for (const whole of ['--whole-org', '--org']) {
      expect(parseArgs(['node', 'x', '--target', 'DEV', whole, '--dry-run'])).toMatchObject({
        act: 'empty',
        request: { mode: 'org' },
        dryRun: true,
      });
    }
  });

  it('documents --whole-org, and --org only as the older name it still reads', () => {
    const help = helpText();
    expect(help).toContain('  --whole-org            empty every object people work in');
    expect(help).toContain('Options of --whole-org:');
    expect(help).toMatch(/--org {18}the older name of --whole-org/);
    expect(help).not.toMatch(/\(--objects <A,B> \| --org /);
  });

  it.each([
    [['--objects', 'Contact', '--org', '--dry-run'], '--objects and --org go apart'],
    [['--objects', 'Contact', '--whole-org', '--dry-run'], '--objects and --whole-org go apart'],
    [
      ['--dry-run'],
      'Name the objects to empty with --objects <A,B>, or every one with --whole-org.',
    ],
    [
      ['--objects', 'Contact', '--exclude-object', 'Case', '--dry-run'],
      'goes with --whole-org alone',
    ],
    [['--objects', 'Contact', '--files', '--dry-run'], 'goes with --whole-org alone'],
    [['--objects', 'Contact', '--unrestorable', '--dry-run'], 'goes with --whole-org alone'],
    [['--undo', 'em-20261113-101500-ab12', '--whole-org', '--yes'], 'does not go with --whole-org'],
    [['--objects', 'Contact', '--dry-run', '--yes'], '--dry-run and --yes go apart'],
    [['--objects', 'Contact; DROP', '--dry-run'], 'is not an object API name'],
    [
      ['--undo', 'em-20261113-101500-ab12', '--dry-run', '--yes'],
      '--dry-run and --yes go apart: a dry run writes nothing',
    ],
    [['--resume', 'em-20261113-101500-ab12', '--dry-run'], 'does not go with --dry-run'],
    [['--undo', 'last', '--yes'], 'names no emptying'],
    [['--undo', 'em-20261113-101500-ab12', '--objects', 'Contact', '--yes'], 'does not go with'],
    [['--org', '--dry-run', '--audit', 'trail.json'], 'a dry run adds no entry'],
    [['--org', '--dry-run=true'], 'takes no value'],
    [
      ['--undo', 'em-20261113-101500-ab12', '--accept-people-active', '--yes'],
      'does not go with --accept-people-active',
    ],
  ])('refuses, exit 2, the bad line %j', async (line, said) => {
    const h = harness();

    const { code, stderr } = await h.run('--target', 'DEV', ...line);

    expect(code).toBe(2);
    expect(stderr).toContain(said);
    expect(h.connected).toEqual([]);
  });

  it('reads a run by its id or by the folder of its journal', () => {
    expect(runIdOf('em-20261113-101500-ab12')).toBe('em-20261113-101500-ab12');
    expect(runIdOf('/home/me/.sandforge/empty/00D/em-20261113-101500-ab12/')).toBe(
      'em-20261113-101500-ab12',
    );
    expect(runIdOf('latest')).toBeUndefined();
  });

  it('asks the whole org with its options, and the objects named once each', () => {
    expect(
      parseArgs([
        'node',
        'x',
        '--target',
        'DEV',
        '--org',
        '--exclude-object',
        'Case',
        '--exclude-object',
        'Lead',
        '--files',
        '--unrestorable',
        '--dry-run',
      ]),
    ).toMatchObject({
      act: 'empty',
      request: { mode: 'org', excluded: ['Case', 'Lead'], files: true, unrestorable: true },
      dryRun: true,
    });
    expect(
      parseArgs(['node', 'x', '--target', 'DEV', '--objects', 'Contact, Case,Contact', '--yes']),
    ).toMatchObject({ request: { mode: 'objects', objects: ['Contact', 'Case'] }, dryRun: false });
  });

  it('names the flag that accepts a refusal, and only where one does', () => {
    expect(refusalWords({ code: 'NO_UNDO', message: 'Accept it.' }).message).toBe(
      'Accept it. (--accept-no-undo accepts it)',
    );
    expect(refusalWords({ code: 'PEOPLE_ACTIVE', message: 'Wait.' }).message).toBe(
      'Wait. (--accept-people-active accepts it)',
    );
    expect(refusalWords({ code: 'OPEN_RUN', message: 'Resume it.' }).message).toBe('Resume it.');
  });

  it('answers a refused checkpoint first with what this command has: fewer objects, or no checkpoint', () => {
    const past = {
      code: 'TOO_MANY_RECORDS',
      message:
        'The objects this checkpoint would keep hold 700000 records in dev, past its limit of ' +
        '500000: pick fewer objects. No record was read.',
    };
    const budget = { code: 'API_BUDGET', message: 'This checkpoint takes about 900 API requests.' };

    expect(refusalWords(past).message).toBe(
      'The checkpoint first was refused: the objects this checkpoint would keep hold 700000 ' +
        'records in dev, past its limit of 500000. Empty fewer objects (--objects, or ' +
        '--exclude-object with --whole-org), or leave out --checkpoint-first to empty without one.',
    );
    // A refusal both the checkpoint and the emptying meet is the checkpoint's when it is the one it said.
    expect(refusalWords(budget, budget).message).toMatch(
      /^The checkpoint first was refused: this checkpoint takes about 900 API requests\. Empty fewer/,
    );
    expect(refusalWords(budget).message).toBe(budget.message);
  });

  it('names the folder the checkpoints move to where it cannot keep them: SANDFORGE_JOURNAL_DIR', async () => {
    const h = harness({ org: withEmptyObjects() });
    writeFileSync(join(h.dir, 'checkpoints'), 'x');

    const { code, stderr } = await h.run('--target', 'DEV', '--objects', 'Contact', '--dry-run');

    expect(code).toBe(1);
    expect(stderr).toContain(
      `The org's lock and a checkpoint taken first cannot be kept in ${join(h.dir, 'checkpoints')}: ` +
        'it is a file, not a folder. SANDFORGE_JOURNAL_DIR=<folder> names a folder for them, or ' +
        'move the file away. Nothing was read or deleted.',
    );
  });

  it('ends a run 0 done, 3 partial, 1 failed, and with the stop’s code when one stopped it', () => {
    expect(emptyExitCode('success')).toBe(0);
    expect(emptyExitCode('partial')).toBe(3);
    expect(emptyExitCode('failure')).toBe(1);
    expect(emptyExitCode('cancelled', 'SIGINT')).toBe(130);
    expect(emptyExitCode('cancelled', 'SIGTERM')).toBe(143);
  });
});

describe('sandforge-empty: the dry run', () => {
  it('says what it would delete and what goes along, deletes nothing and keeps no journal', async () => {
    const h = harness();

    const { code, stdout, stderr } = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Account',
      '--dry-run',
      '--accept-no-undo',
      '--json',
    );

    // An account a case names stays: it ends as the emptying does, below.
    expect(code).toBe(3);
    const answer = JSON.parse(stdout) as {
      tool: string;
      dryRun: boolean;
      preview: {
        passes: Array<{ objectApiName: string }>;
        along: Array<{ objectApiName: string }>;
      };
      wouldBeRefusedCodes?: string[];
    };
    expect(answer).toMatchObject({ tool: 'sandforge-empty', action: 'empty', dryRun: true });
    expect(answer.preview.passes.map((pass) => pass.objectApiName)).toContain('Account');
    expect(answer.preview.along.map((along) => along.objectApiName)).toContain('Contact');
    expect(answer.wouldBeRefusedCodes).toBeUndefined();
    expect(stderr).toContain('Emptied, in the order the run deletes them:');
    expect(stderr).toContain('Going along, deleted by the org with a record emptied:');
    // Its last lines, on stderr beside the JSON: what it would do, and the line that does it.
    expect(stderr.trimEnd().split('\n').slice(-5)).toEqual([
      'Dry run: nothing was written to DEV.',
      expect.stringMatching(/^Would delete [\d,]+ records? in \d+ objects?, to the recycle bin\.$/),
      'A real run would go. To run it:',
      `  ${commandOf('empty')} --target DEV --objects Account --accept-no-undo --json --yes`,
      'The emptying would end partial, exit 3: Account: 1 would stay, kept by Case.AccountId.',
    ]);
    expect(answer).toMatchObject({ wouldEnd: 'partial' });
    expect(h.org.sent).toEqual([]);
    expect(journals(h)).toEqual([]);

    const line = ['--target', 'DEV', '--objects', 'Account', '--accept-no-undo'];
    const emptied = await h.run(...line, '--yes', '--json');
    expect(emptied.code).toBe(3);
    expect(JSON.parse(emptied.stdout)).toMatchObject({ result: { status: 'partial' } });
    expect(h.org.live('Account')).toEqual([SALES.account2]);

    // Its undo as well, by what no undelete brings back: 0 when nothing stays deleted.
    const { runId } = (JSON.parse(emptied.stdout) as { result: DataOpsEmptyRunResult }).result;
    const undo = ['--target', 'DEV', '--undo', runId];
    const dry = await h.run(...undo, '--dry-run', '--json');
    const undone = await h.run(...undo, '--yes', '--json');
    expect(dry.code).toBe(undone.code);
  });

  it('ends its dry run in failure, exit 1, when every record it would send is kept, as the emptying does', async () => {
    const h = harness();
    const { memory } = h.org;
    memory.trash('Account', SALES.account1);

    const line = ['--target', 'DEV', '--objects', 'Account', '--accept-no-undo'];
    const dry = await h.run(...line, '--dry-run', '--json');
    const emptied = await h.run(...line, '--yes', '--json');

    expect([dry.code, emptied.code]).toEqual([1, 1]);
    expect(JSON.parse(dry.stdout)).toMatchObject({ wouldEnd: 'failure' });
    expect(JSON.parse(emptied.stdout)).toMatchObject({
      result: { runId: '', status: 'failure', totals: { deleted: 0, refused: 1 } },
    });
    expect(emptied.stderr).toContain('  Account: 1 kept by Case.AccountId');
    expect(emptied.stderr).not.toContain('holds nothing');
    expect(h.org.live('Account')).toEqual([SALES.account2]);
    expect(dry.stderr).not.toContain('hold no record to delete');
    expect(dry.stderr.trimEnd().split('\n').at(-1)).toBe(
      'The emptying would end in failure, exit 1: Account: 1 would stay, kept by Case.AccountId.',
    );
  });

  describe('of the relations of contacts alone', () => {
    const DIRECT =
      'cannot delete the relation of a contact to the account it is directly related to';
    const line = ['--target', 'DEV', '--objects', 'AccountContactRelation', '--accept-no-undo'];
    /** An org whose contacts are each directly related to an account, and `others` to another too. */
    const relationsOf = (others: number): Harness => {
      const org = new MemoryEmptyOrg(relatedContactsSpecs(3, others));
      for (const { Id, IsDirect } of org.memory.all('AccountContactRelation')) {
        if (IsDirect === true) org.memory.refuse.set(Id, DIRECT);
      }
      return harness({ org });
    };

    it('says it would delete none when each goes only with its contact, sends none, and says what deletes them', async () => {
      const h = relationsOf(0);

      const dry = await h.run(...line, '--dry-run');

      expect(dry.code).toBe(1);
      expect(dry.stdout.trimEnd().split('\n').slice(-4)).toEqual([
        'Dry run: nothing was written to DEV.',
        'Would delete no record.',
        'A real run would fail too: fix what the lines above name, then run the dry run again.',
        'The emptying would end in failure, exit 1: AccountContactRelation: 3 would stay, deleted ' +
          'only with their contact.',
      ]);

      const emptied = await h.run(...line, '--yes', '--json');
      expect(emptied.code).toBe(1);
      expect(JSON.parse(emptied.stdout)).toMatchObject({
        result: { status: 'failure', totals: { deleted: 0, refused: 3 } },
      });
      expect(emptied.stderr).toContain('Empty Contact too to delete them.');
      expect(h.org.sent).toEqual([]);

      // As it says: emptied with their contacts, none is left.
      const both = ['--target', 'DEV', '--objects', 'AccountContactRelation,Contact'];
      expect((await h.run(...both, '--accept-no-undo', '--yes')).code).toBe(0);
      expect(h.org.live('AccountContactRelation')).toEqual([]);
    });

    it('counts those that go alone when some are direct, and the run then deletes as many', async () => {
      const h = relationsOf(2);

      const dry = await h.run(...line, '--dry-run', '--json');

      expect(dry.code).toBe(3);
      expect(JSON.parse(dry.stdout)).toMatchObject({
        wouldEnd: 'partial',
        preview: { total: { records: 2, objects: 1 } },
      });
      expect(dry.stderr).toContain('\nWould delete 2 records in 1 object, to the recycle bin.\n');
      expect(dry.stderr.trimEnd().split('\n').at(-1)).toBe(
        'The emptying would end partial, exit 3: AccountContactRelation: 3 would stay, deleted ' +
          'only with their contact.',
      );

      const emptied = await h.run(...line, '--yes', '--json');
      expect(emptied.code).toBe(3);
      expect(JSON.parse(emptied.stdout)).toMatchObject({
        result: { status: 'partial', totals: { deleted: 2, refused: 3 } },
      });
      expect(h.org.live('AccountContactRelation')).toHaveLength(3);
    });
  });

  it('exits 1 when a run would be refused, every refusal named with its code', async () => {
    const h = harness();

    const { code, stdout, stderr } = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Account,Case',
      '--hard-delete',
      '--dry-run',
      '--json',
    );

    expect(code).toBe(1);
    const answer = JSON.parse(stdout) as { wouldBeRefusedCodes: string[] };
    expect(answer.wouldBeRefusedCodes).toContain('HARD_DELETE_NOT_PERMITTED');
    expect(stderr).toContain('a real run would be refused (HARD_DELETE_NOT_PERMITTED)');
    expect(stderr).toContain('the user does not hold Bulk API Hard Delete');
    expect(stderr.trimEnd().split('\n').at(-1)).toMatch(
      /^A real run would be refused, \d+ reasons?, said above: .*HARD_DELETE_NOT_PERMITTED/,
    );
    expect(h.org.sent).toEqual([]);
    // It names no one, and says what it did: it read, it deleted nothing.
    expect(`${stdout}${stderr}`).not.toContain('tester@example.com');
    expect(stderr).toContain('the user SandForge deletes as');
    expect(stderr).not.toContain('No record was read or deleted');
  });

  it('says that a run asked to mute would be refused for a user who cannot assign permission sets, under MUTE_NO_RIGHT, and assigns nothing', async () => {
    // Every other command's dry run was held to it; this one was never looked at.
    const h = harness({
      automation: (objects) => ({
        ...nothingFires(objects),
        objects: [
          {
            objectApiName: 'Contact',
            flows: [
              {
                apiName: 'Guard_Delete',
                label: 'Guard Delete',
                timing: 'beforeSave' as const,
                startsOn: 'delete' as const,
                condition: 'read' as const,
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
      }),
    });
    // The org's type and the right of its user, as the mute reads them; an
    // assignment would be a create, which none is.
    const asked: string[] = [];
    const created: string[] = [];
    vi.mocked(getJsforceConnection).mockResolvedValue({
      query: async (soql: string) => {
        asked.push(soql);
        if (soql.includes('FROM Organization')) {
          return { records: [{ Id: EMPTY_ORG_ID, IsSandbox: true }], totalSize: 1, done: true };
        }
        if (soql === ASSIGN_RIGHT_SOQL) {
          return {
            records: [{ PermissionsAssignPermissionSets: false, PermissionsManageUsers: false }],
            totalSize: 1,
            done: true,
          };
        }
        throw new Error(`unexpected ${soql}`);
      },
      sobject: (name: string) => ({
        create: async () => {
          created.push(name);
          throw new Error(`no ${name} is written by a dry run`);
        },
      }),
      identity: async () => ({ user_id: fakeId('005', 1), organization_id: EMPTY_ORG_ID }),
    } as never);

    const { code, stdout, stderr } = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Contact',
      '--mute-automation',
      '--dry-run',
      '--json',
    );

    expect(code).toBe(1);
    expect(asked).toContain(ASSIGN_RIGHT_SOQL);
    const answer = JSON.parse(stdout) as {
      wouldBeRefused: string[];
      wouldBeRefusedCodes: string[];
    };
    expect(answer.wouldBeRefusedCodes).toContain('MUTE_NO_RIGHT');
    expect(answer.wouldBeRefused[answer.wouldBeRefusedCodes.indexOf('MUTE_NO_RIGHT')]).toContain(
      NO_ASSIGN_RIGHT,
    );
    expect(stderr).toContain('a real run would be refused (MUTE_NO_RIGHT)');
    expect(created).toEqual([]);
    expect(h.org.sent).toEqual([]);

    // A run is refused under the same code, nothing assigned or deleted.
    const run = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Contact',
      '--mute-automation',
      '--yes',
      '--json',
    );
    expect(run.code).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({ refused: { code: 'MUTE_NO_RIGHT' } });
    expect(created).toEqual([]);
    expect(h.org.sent).toEqual([]);
  });

  it('gives in --json the requests its estimate priced and those the dry run sent, counted as sent', async () => {
    const h = harness();

    const { code, stdout } = await h.run('--target', 'DEV', '--org', '--dry-run', '--json');

    expect(code).toBe(1);
    const answer = JSON.parse(stdout) as { apiRequests: { estimate: number; sent: number } };
    expect(answer.apiRequests.sent).toBe(h.org.requestsSent());
    expect(answer.apiRequests.estimate).toBeGreaterThan(2 * answer.apiRequests.sent);
  });

  it('counts in what it sent the requests that connected the org and checked its connections, beside the dry run’s and the run’s', async () => {
    interface Said {
      apiRequests: { estimate: number; sent: number; byPhase: Record<string, number> };
    }
    const dry = harness({ connecting: 5 });
    const run = harness({ org: withEmptyObjects(), connecting: 5 });

    const dryRun = JSON.parse(
      (await dry.run('--target', 'DEV', '--org', '--dry-run', '--json')).stdout,
    ) as Said;
    const ran = JSON.parse(
      (await run.run('--target', 'DEV', '--org', '--yes', '--accept-no-undo', '--json')).stdout,
    ) as Said;

    expect(dryRun.apiRequests.sent).toBe(dry.org.requestsSent() + 5);
    expect(ran.apiRequests.sent).toBe(run.org.requestsSent() + 5);
    expect(ran.apiRequests.sent).toBeLessThanOrEqual(ran.apiRequests.estimate);
    // Each part named: the estimate is of the last two alone.
    expect(dryRun.apiRequests.byPhase).toEqual({
      connection: 5,
      dryRun: dry.org.requestsSent(),
    });
    const { connection, dryRun: read, run: deleted, ...others } = ran.apiRequests.byPhase;
    expect(others).toEqual({});
    expect([connection, read! + deleted!]).toEqual([5, run.org.requestsSent()]);
    expect(deleted).toBeGreaterThan(0);
  });

  it('lists the objects that hold records, and how many hold none, the JSON keeping every one', async () => {
    const h = harness({ org: withEmptyObjects() });

    const { stdout, stderr } = await h.run('--target', 'DEV', '--org', '--dry-run', '--json');

    const emptied = stderr.slice(
      stderr.indexOf('Emptied, in the order'),
      stderr.indexOf('\n\n', stderr.indexOf('Emptied, in the order')),
    );
    const answer = JSON.parse(stdout) as {
      preview: { passes: Array<{ objectApiName: string; records: { records?: number } }> };
    };
    const holding = answer.preview.passes.filter((pass) => pass.records.records !== 0);
    const empty = answer.preview.passes.length - holding.length;
    expect(empty).toBeGreaterThan(0);
    for (const pass of holding) expect(emptied).toContain(pass.objectApiName);
    for (const pass of answer.preview.passes.filter((each) => each.records.records === 0)) {
      expect(emptied).not.toMatch(new RegExp(`^  ${pass.objectApiName} `, 'm'));
    }
    expect(emptied).toContain(`and ${empty} object(s) holding no record (--json lists them)`);
  });
});

describe('sandforge-empty: production', () => {
  it('refuses an org the registry has as production, exit 1, whatever is given, and reads none of its records', async () => {
    const h = harness({ registeredProduction: true });

    const { code, stdout, stderr } = await h.run(
      '--target',
      'PROD',
      '--objects',
      'Contact',
      '--yes',
      '--accept-automation',
      '--accept-emails',
      '--accept-no-undo',
      '--json',
    );

    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'PRODUCTION' } });
    expect(stderr).toContain('nothing lifts this');
    expect(h.sent.map((request) => request.type)).toEqual(['dataops:empty:preview']);
    expect(h.org.sent).toEqual([]);
    expect(h.org.live('Contact')).toHaveLength(3);
  });

  it('refuses an org that says it is production though its alias was registered otherwise, exit 1', async () => {
    const h = harness({
      org: new MemoryEmptyOrg(emptySalesSpecs(), { production: { edition: 'Enterprise Edition' } }),
    });

    const { code, stdout } = await h.run('--target', 'DEV', '--org', '--dry-run', '--json');

    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'PRODUCTION' } });
    expect(h.org.sent).toEqual([]);
  });
});

describe('sandforge-empty: a person account’s contacts', () => {
  it('says they stay when the accounts are not emptied, each going only with its account, never that they go with it', async () => {
    const h = harness();
    const { stdout } = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Contact',
      '--dry-run',
      '--json',
    );
    const answer = JSON.parse(stdout) as EmptyPreviewAnswer;

    const lines = previewLines('DEV', {
      ...answer,
      refusals: [],
      preview: {
        ...answer.preview,
        refusals: [
          { code: 'personAccountContact', objectApiName: 'Contact', records: { records: 5 } },
        ],
      },
    });

    expect(lines).toContain(
      '  Contact: 5 — person account contact(s): left, as each is deleted only with its account',
    );
    expect(lines.join('\n')).not.toContain('they go with their account');
  });
});

describe('sandforge-empty: what a count leaves out, said', () => {
  /** A dry run of the accounts, its preview as `preview` says beside it. */
  const linesOf = async (
    preview: (answer: EmptyPreviewAnswer['preview']) => Partial<EmptyPreviewAnswer['preview']>,
    more: Partial<EmptyPreviewAnswer> = {},
  ): Promise<string[]> => {
    const h = harness();
    const { stdout } = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Account',
      '--dry-run',
      '--json',
    );
    const answer = JSON.parse(stdout) as EmptyPreviewAnswer;
    return previewLines('DEV', {
      ...answer,
      refusals: [],
      ...more,
      preview: { ...answer.preview, ...preview(answer.preview) },
    });
  };

  it('says whose undo it ends, before it runs and once it ran', async () => {
    const startedAt = '2026-11-12T10:00:00.000Z';
    const before = 'em-20261112-100000-abcd';
    const lines = await linesOf(() => ({}), { endsUndoOf: { runId: before, startedAt } });
    expect(lines).toContain(
      `ends the undo of ${before}, the emptying of DEV begun ${startedAt}: --undo ${before} ` +
        'brings back what it deleted until this one has run',
    );

    const ran = {
      runId: 'em-20261113-100000-abcd',
      status: 'success',
      hard: false,
      passes: [],
      totals: { deleted: 1, gone: 0, refused: 0, notReached: 0 },
      undo: { offered: true },
      notes: [],
      startedAt,
      finishedAt: startedAt,
    } as const;
    const said = 'no undo any more of the emptying before';
    expect(runLines('DEV', { ...ran, passes: [], notes: [] }).join('\n')).not.toContain(said);
    expect(runLines('DEV', { ...ran, passes: [], notes: [], removedRuns: [before] })).toContain(
      `${said}: ${before}`,
    );
  });

  it('says a count cut short at least, or about where it may count more too, and the objects whose routes were not read', async () => {
    const lines = await linesOf(() => ({
      along: [
        {
          objectApiName: 'Task',
          records: { records: 1, atMost: true, atLeast: true },
          via: [{ field: 'WhoId', parent: 'Contact', emptied: 'Contact', records: { records: 1 } }],
          routesNotRead: ['AssetWarranty', 'MaintenanceAsset'],
        },
      ],
      total: { records: 4, objects: 2, uncounted: [], atLeast: true },
    }));

    expect(lines).toContain('at least 4 record(s) of 2 object(s)');
    expect(lines.join('\n')).toContain(
      'Task                                     about 1  (WhoId → Contact); routes through ' +
        'AssetWarranty, MaintenanceAsset not read, there may be more',
    );
  });

  it('says the relations of contacts to other accounts go before the accounts they would keep', async () => {
    const lines = await linesOf(() => ({
      refusals: [
        {
          code: 'relatedToOtherAccounts',
          objectApiName: 'AccountContactRelation',
          records: { records: 3 },
        },
      ],
    }));

    expect(lines).toContain(
      '  AccountContactRelation: 3 — relation(s) of contacts to other accounts: deleted first, ' +
        'as Salesforce refuses an account while one of its contacts is related to another',
    );
  });

  it('names the objects it could not read who changed records of, rather than let none stand for all', async () => {
    const kept = 'Badge__c (its records keep neither who changed them last nor when)';
    const lines = await linesOf(() => ({}), {
      peopleActive: { people: 0, unread: [kept, 'Case: REQUEST_LIMIT_EXCEEDED'] },
    });

    expect(lines.map((line) => line.trim())).toContain(
      `who changed records in the last hour could not be read for: ${kept}; Case: ` +
        'REQUEST_LIMIT_EXCEEDED — their work, if any, is lost with the emptying and is not ' +
        'counted here',
    );
    const read = await linesOf(() => ({}));
    expect(read.join('\n')).not.toContain('could not be read for');
  });

  it('says which records with no creation date it leaves once changed, and the objects nothing dates', async () => {
    const lines = await linesOf((preview) => ({
      passes: preview.passes.map((pass) =>
        pass.objectApiName === 'Account' ? { ...pass, datedBy: 'SystemModstamp' } : pass,
      ),
      leftOut: [{ objectApiName: 'Undated__c', reason: 'undated' }],
    }));

    expect(lines.find((line) => line.startsWith('  Account '))).toMatch(
      /; its records have no creation date: those changed after the read are left too$/,
    );
    expect(lines).toContain(
      '  Undated__c: nothing dates its records: those made since could not be told apart and left',
    );
  });

  it('counts what a run left as made since, or as made or changed since where only a change is dated', () => {
    const pass = { planned: 1, deleted: 1, gone: 0, refused: 0, madeSince: 2, reasons: [] };
    const lines = runLines('DEV', {
      runId: 'em-20261112-100000-abcd',
      status: 'success',
      hard: false,
      passes: [
        { ...pass, objectApiName: 'Account' },
        { ...pass, objectApiName: 'Badge__c', datedBy: 'SystemModstamp' },
      ],
      totals: { deleted: 2, gone: 0, refused: 0, notReached: 0 },
      undo: { offered: true },
      notes: [],
      startedAt: '2026-11-12T10:00:00.000Z',
      finishedAt: '2026-11-12T10:00:01.000Z',
    });

    expect(lines.find((line) => line.startsWith('  Account '))).toMatch(
      /deleted 1, made since and left 2$/,
    );
    expect(lines.find((line) => line.startsWith('  Badge__c '))).toMatch(
      /deleted 1, made or changed since and left 2$/,
    );
  });

  it('says under the rewind to the checkpoint it took first the flags that rewind may need, and that of a sandbox marked Staging', () => {
    const result = {
      runId: 'em-20261112-100000-abcd',
      status: 'success' as const,
      hard: false,
      passes: [],
      totals: { deleted: 0, gone: 0, refused: 0, notReached: 0 },
      undo: { offered: true as const },
      checkpoint: {
        state: 'taken' as const,
        checkpointId: 'ck-20261112-095900-a1b2',
        name: 'Before emptying objects 2026-11-12 09:59 UTC',
        takenAt: '2026-11-12T09:59:00.000Z',
        expiresAt: null,
        objects: ['Account'],
        records: 2,
        bytes: 1_000,
        requests: 9,
        added: [],
        notHeld: [],
      },
      notes: [],
      startedAt: '2026-11-12T10:00:00.000Z',
      finishedAt: '2026-11-12T10:00:01.000Z',
    };

    const marked = runLines('DEV', result, true);
    const at = marked.findIndex((line) => line.startsWith('checkpoint taken first: '));

    // The emptying read nothing of what runs as records come back.
    expect(marked[at + 1]).toContain('refused without --accept-automation when something does');
    expect(marked[at + 2]).toMatch(
      /^ {2}DEV is a sandbox marked Staging, .* refused without --accept-staging, which accepts it\.$/,
    );
    const plain = runLines('DEV', result).join('\n');
    expect(plain).toContain('refused without --accept-automation when something does');
    expect(plain).not.toContain('--accept-staging');
  });

  it('says the relations of contacts to other accounts Undo would not bring back, and how many at most', async () => {
    const lines = await linesOf(() => ({
      undoLost: [
        {
          objectApiName: 'AccountContactRelation',
          field: 'AccountId',
          parent: 'Account',
          reason: 'relatedToOtherAccounts',
          records: { records: 3, atMost: true },
        },
      ],
    }));

    expect(lines).toContain(
      '  AccountContactRelation of contacts to other accounts: Salesforce does not bring them ' +
        'back once deleted on their own, or once the contact and that account are both deleted: ' +
        '3 at most',
    );
  });

  it('says what blocks stays, what it keeps of an emptied object, and those going along that block', async () => {
    const lines = await linesOf((preview) => ({
      passes: preview.passes.map((pass) =>
        pass.objectApiName === 'Account' ? { ...pass, blocked: { records: 2 } } : pass,
      ),
      along: [
        {
          objectApiName: 'Opportunity',
          records: { records: 1 },
          via: [
            { field: 'AccountId', parent: 'Account', emptied: 'Account', records: { records: 1 } },
          ],
          blocking: { records: 1 },
        },
        {
          objectApiName: 'Contract',
          records: { records: 2 },
          via: [
            { field: 'AccountId', parent: 'Account', emptied: 'Account', records: { records: 2 } },
          ],
          mayRefuse: true,
        },
      ],
      blockers: [
        {
          objectApiName: 'Opportunity',
          field: 'AccountId',
          parent: 'Account',
          records: { records: 1 },
          keeps: { records: 1 },
        },
      ],
    }));
    const said = lines.join('\n');

    expect(said).toMatch(/ {2}Account {34}\d+, 2 kept by what blocks them, which stay/);
    expect(said).toContain(
      'Opportunity                              1  (AccountId → Account); 1 more block the delete and stay',
    );
    expect(said).toContain(
      '2  (AccountId → Account); the org may refuse the delete of what they hang from instead: ' +
        'name Contract too, and they go first',
    );
    expect(said).toContain('they stay, and so do the records they name');
    expect(said).toContain('  Opportunity.AccountId → Account: 1, keeping 1 Account');
  });
});

describe('sandforge-empty: a Partial Copy or Full sandbox', () => {
  it('refuses the whole org of a sandbox whose data storage says it copies production, exit 1, before anything is read: the panel knows whether it is marked Staging', async () => {
    const h = harness({ sandboxStorageMB: 5_120 });

    const { code, stdout, stderr } = await h.run('--target', 'UAT', '--org', '--dry-run', '--json');

    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'COPY_SANDBOX' } });
    expect(stderr).toContain('UAT is a Partial Copy or Full sandbox');
    expect(stderr).toContain('DataOps Emptying in the panel');
    expect(h.sent).toEqual([]);
    expect(h.org.sent).toEqual([]);
  });

  it('lets objects picked there be emptied, Production Guard asked, and the whole of a scratch org', async () => {
    const copy = harness({ sandboxStorageMB: 5_120 });
    const scratch = harness({ sandboxStorageMB: 500 });

    const picked = await copy.run('--target', 'UAT', '--objects', 'Contact', '--dry-run', '--json');
    const whole = await scratch.run('--target', 'DEV', '--org', '--dry-run', '--json');

    expect(JSON.parse(picked.stdout)).not.toHaveProperty('refused');
    expect(copy.sent.map((request) => request.type)).toEqual(['dataops:empty:preview']);
    expect(JSON.parse(whole.stdout)).not.toHaveProperty('refused');
    expect(scratch.sent.map((request) => request.type)).toEqual(['dataops:empty:preview']);
  });

  it('has the resume of a masking sandforge dataops left open mask again what an undo brings back', async () => {
    const h = harness();
    const ran = await h.run('--target', 'DEV', '--objects', 'Contact', '--yes', '--json');
    const { result } = JSON.parse(ran.stdout) as { result: DataOpsEmptyRunResult };
    const storeDir = defaultBackupStoreOf();
    mkdirSync(storeDir, { recursive: true });
    const { listed } = openMasking(fileConfigStore(join(storeDir, 'snapshots.json')), storeDir, {
      orgId: 'DEV',
      objectApiName: 'Contact',
      field: 'Email',
      lastId: '003zzzzzzzzzzzzAAA',
      lastActivityAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const inClear =
      'Contact: up to 3 records back in clear, which a masking left stopped on DEV had gone past';
    try {
      // Its dry run says so first, and has the masking take nothing yet.
      const undo = ['--target', 'DEV', '--undo', result.runId];
      const dry = await h.run(...undo, '--dry-run', '--json');
      expect([dry.code, h.org.live('Contact'), await listed()]).toEqual([0, [], []]);
      const answer = JSON.parse(dry.stdout) as Record<string, unknown>;
      expect(answer).toMatchObject({
        action: 'undo',
        runId: result.runId,
        dryRun: true,
        preview: {
          objects: [{ objectApiName: 'Contact', records: 3 }],
          maskings: {
            inClear: [{ objectApiName: 'Contact', records: 3 }],
            slices: [{ setId: 'set-1', maskAgain: 3 }],
          },
        },
      });
      const said = await h.run(...undo, '--dry-run');
      expect(said.stdout).toContain(inClear);
      expect(said.stdout).toContain(`--undo ${result.runId} --yes brings them back`);

      const undone = await h.run(...undo, '--yes', '--json');

      // Said with the count before its first write, then done.
      expect(undone.stderr).toContain(inClear);
      expect(undone.stderr.indexOf(inClear)).toBeLessThan(undone.stderr.indexOf('undid the'));
      expect((await listed()).sort()).toEqual(h.org.live('Contact').sort());
      expect(JSON.parse(undone.stdout)).toMatchObject({
        result: {
          notes: expect.arrayContaining([
            expect.stringMatching(
              /^The masking in slices set-1 is still open, and 3 of the records .+ run again as it was with --resume, masks them/,
            ),
          ]) as unknown,
        },
      });
    } finally {
      rmSync(storeDir, { recursive: true, force: true });
    }
  });

  it('tells a masking left open in another folder of what an undo brings back once --masking-store names it, and says where it looks when none does', async () => {
    const h = harness();
    const ran = await h.run('--target', 'DEV', '--objects', 'Contact', '--yes', '--json');
    const { result } = JSON.parse(ran.stdout) as { result: DataOpsEmptyRunResult };
    const folder = mkdtempSync(join(tmpdir(), 'sandforge-masking-store-'));
    const { listed } = openMasking(fileConfigStore(join(folder, 'snapshots.json')), folder, {
      orgId: 'DEV',
      objectApiName: 'Contact',
      field: 'Email',
      lastId: '003zzzzzzzzzzzzAAA',
      lastActivityAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const undo = ['--target', 'DEV', '--undo', result.runId];
    const alone = `a masking left stopped is looked for in ${defaultBackupStoreOf()} alone`;
    try {
      const blind = await h.run(...undo, '--dry-run', '--json');
      expect(blind.stderr).toContain(alone);
      expect(JSON.parse(blind.stdout)).toMatchObject({ maskingStores: [defaultBackupStoreOf()] });
      expect(blind.stdout).not.toContain('inClear');

      const dry = await h.run(...undo, '--masking-store', folder, '--dry-run', '--json');
      expect(dry.stderr).not.toContain(alone);
      expect(JSON.parse(dry.stdout)).toMatchObject({
        preview: { maskings: { inClear: [{ objectApiName: 'Contact', records: 3 }] } },
        maskingStores: [defaultBackupStoreOf(), folder],
      });

      await h.run(...undo, '--masking-store', folder, '--yes', '--json');
      expect((await listed()).sort()).toEqual(h.org.live('Contact').sort());

      // An emptying gives nothing back.
      const refused = await h.run(
        ...['--target', 'DEV', '--objects', 'Contact', '--dry-run', '--masking-store', folder],
      );
      expect(refused.code).toBe(2);
      expect(refused.stderr).toContain('--masking-store goes with --undo');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('refuses to take up a whole org’s run there, exit 1, and still undoes it: an undo deletes nothing', async () => {
    const h = harness({ org: withEmptyObjects(), sandboxStorageMB: 500 });
    h.org.beforeDelete = (_via, objectApiName) => {
      if (objectApiName === 'Contact') {
        h.org.beforeDelete = undefined;
        process.emit('SIGINT');
      }
    };
    const stopped = await h.run('--target', 'DEV', '--org', '--yes', '--accept-no-undo', '--json');
    const { result } = JSON.parse(stopped.stdout) as { result: DataOpsEmptyRunResult };
    expect(result.status).toBe('cancelled');
    h.storage.mb = 5_120;

    const resumed = await h.run('--target', 'DEV', '--resume', result.runId, '--yes', '--json');
    const undone = await h.run('--target', 'DEV', '--undo', result.runId, '--yes', '--json');

    expect(resumed.code).toBe(1);
    expect(JSON.parse(resumed.stdout)).toMatchObject({ refused: { code: 'COPY_SANDBOX' } });
    expect(JSON.parse(undone.stdout)).not.toHaveProperty('refused');
  });
});

describe('sandforge-empty: a sandbox the editor marks Staging', () => {
  /** A Developer sandbox, by its data storage, marked Staging on this machine. */
  const marked = async (options: Parameters<typeof harness>[0] = {}): Promise<Harness> => {
    const h = harness({ sandboxStorageMB: 200, ...options });
    await keepStagingMark(EMPTY_ORG_ID, true, { root: join(h.dir, 'checkpoints') });
    return h;
  };

  it('refuses to empty the whole of it, as the panel does, --accept-staging given or not, exit 1, before anything is read', async () => {
    const h = await marked();

    for (const how of [
      ['--dry-run'],
      ['--yes', '--accept-no-undo'],
      ['--yes', '--accept-staging'],
    ]) {
      const { code, stdout, stderr } = await h.run(
        ...['--target', 'UAT', '--whole-org', '--json', ...how],
      );

      expect(code).toBe(1);
      expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'STAGING_ORG' } });
      expect(stderr).toContain('UAT is a sandbox marked Staging');
      expect(stderr).toContain('--objects with --accept-staging');
    }
    expect(h.org.live('Contact')).not.toEqual([]);
    expect(h.org.sent).toEqual([]);
  });

  it('refuses it as marked when the file that keeps its mark was cut short, whatever it said', async () => {
    const h = await marked();
    const kept = join(h.dir, 'checkpoints', organizationKey(EMPTY_ORG_ID), STAGING_FILE);
    expect(existsSync(kept)).toBe(true);
    writeFileSync(kept, '{"staging":');

    const { code, stdout } = await h.run(
      ...['--target', 'UAT', '--whole-org', '--yes', '--accept-no-undo', '--json'],
    );

    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'STAGING_ORG' } });
    expect(h.org.sent).toEqual([]);
  });

  it('refuses it as marked rather than as a copy, where it is a full copy marked', async () => {
    const h = await marked({ sandboxStorageMB: 5_120 });

    const { stdout } = await h.run('--target', 'UAT', '--whole-org', '--dry-run', '--json');

    expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'STAGING_ORG' } });
  });

  it('empties the objects picked there once --accept-staging answers, and says so before: the dry run exits 1, as the run refused without it', async () => {
    const h = await marked();
    const line = ['--target', 'UAT', '--objects', 'Contact', '--json'];
    const before = h.org.live('Contact');

    const dry = await h.run(...line, '--dry-run');
    const refused = await h.run(...line, '--yes');

    expect(dry.code).toBe(1);
    expect(JSON.parse(dry.stdout)).toMatchObject({
      tier: 'staging',
      wouldBeRefusedCodes: ['STAGING_UNCONFIRMED'],
    });
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({ refused: { code: 'STAGING_UNCONFIRMED' } });
    expect(refused.stderr).toContain('give --accept-staging to empty the objects picked');
    expect(h.org.live('Contact')).toEqual(before);

    const accepted = await h.run(...line, '--dry-run', '--accept-staging');
    const emptied = await h.run(...line, '--yes', '--accept-staging');

    expect(accepted.code).toBe(0);
    expect(emptied.code).toBe(0);
    expect(h.org.live('Contact')).toEqual([]);
  });

  it('takes a run of picked objects up only with --accept-staging, never one of the whole org, and undoes either without it', async () => {
    const stopAtContact = (h: Harness): void => {
      h.org.beforeDelete = (_via, objectApiName) => {
        if (objectApiName !== 'Contact') return;
        h.org.beforeDelete = undefined;
        process.emit('SIGINT');
      };
    };
    const runIdFrom = (stdout: string): string =>
      (JSON.parse(stdout) as { result: DataOpsEmptyRunResult }).result.runId;
    // Marked once each had begun, as a person marks a sandbox part way through.
    const whole = harness({ org: withEmptyObjects(), sandboxStorageMB: 200 });
    stopAtContact(whole);
    const org = await whole.run(
      '--target',
      'UAT',
      '--whole-org',
      '--yes',
      '--accept-no-undo',
      '--json',
    );
    await keepStagingMark(EMPTY_ORG_ID, true, { root: join(whole.dir, 'checkpoints') });

    const taken = await whole.run(
      '--target',
      'UAT',
      '--resume',
      runIdFrom(org.stdout),
      '--yes',
      '--accept-staging',
      '--json',
    );
    expect(taken.code).toBe(1);
    expect(JSON.parse(taken.stdout)).toMatchObject({ refused: { code: 'STAGING_ORG' } });

    const picked = harness({ sandboxStorageMB: 200 });
    stopAtContact(picked);
    const some = await picked.run(
      '--target',
      'UAT',
      '--objects',
      'Account,Contact',
      '--yes',
      '--accept-no-undo',
      '--json',
    );
    await keepStagingMark(EMPTY_ORG_ID, true, { root: join(picked.dir, 'checkpoints') });
    const resume = ['--target', 'UAT', '--resume', runIdFrom(some.stdout), '--yes', '--json'];

    const unanswered = await picked.run(...resume);
    expect(unanswered.code).toBe(1);
    expect(JSON.parse(unanswered.stdout)).toMatchObject({
      refused: { code: 'STAGING_UNCONFIRMED' },
    });
    const answered = await picked.run(...resume, '--accept-staging');
    expect(JSON.parse(answered.stdout)).not.toHaveProperty('refused');
    const undone = await picked.run(
      '--target',
      'UAT',
      '--undo',
      runIdFrom(some.stdout),
      '--yes',
      '--json',
    );
    expect(JSON.parse(undone.stdout)).not.toHaveProperty('refused');
  });

  it('refuses --accept-staging with --undo, which deletes nothing, exit 2', async () => {
    const h = harness();

    const { code, stderr } = await h.run(
      ...['--target', 'UAT', '--undo', 'em-20261113-101500-ab12', '--yes', '--accept-staging'],
    );

    expect(code).toBe(2);
    expect(stderr).toContain('--undo deletes nothing, and does not go with --accept-staging.');
  });
});

describe('sandforge-empty: a run', () => {
  it('empties as its dry run said, through the page’s handler, keeps a journal and adds the panel’s audit entry', async () => {
    const h = harness();
    const audit = join(h.dir, 'trail.json');

    const { code, stdout, stderr } = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Contact',
      '--yes',
      '--audit',
      audit,
      '--json',
    );

    expect(code).toBe(0);
    const answer = JSON.parse(stdout) as { dryRun: boolean; result: DataOpsEmptyRunResult };
    expect(answer.dryRun).toBe(false);
    expect(answer.result).toMatchObject({ status: 'success', undo: { offered: true } });
    expect(answer.result.totals.deleted).toBe(3);
    expect(h.org.live('Contact')).toEqual([]);
    expect(h.sent.map((request) => request.type)).toEqual([
      'dataops:empty:preview',
      'dataops:empty:run',
    ]);
    expect(journals(h)).toEqual([answer.result.runId]);
    expect(stderr).toContain(`--undo ${answer.result.runId} --yes brings them back`);
    // The panel's own entry, as its handler recorded it in the host's trail.
    expect(new AuditTrailStore(fileConfigStore(audit)).list().entries).toEqual([
      expect.objectContaining({
        action: 'cleanup_delete',
        module: 'dataops',
        orgAlias: 'DEV',
        outcome: 'success',
        objects: [expect.objectContaining({ objectApiName: 'Contact', deleted: 3 })],
        details: expect.objectContaining({ empty: 'run', runId: answer.result.runId }),
      }),
    ]);
  });

  it("adds its entry to this machine's audit trail without --audit, which Reports lists, once", async () => {
    // An emptying recorded nothing without --audit: Reports listed none of
    // what the command deleted.
    const h = harness();
    const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
    const before = trail().length;

    const { code, stdout } = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Contact',
      '--yes',
      '--json',
    );

    expect(code).toBe(0);
    const answer = JSON.parse(stdout) as { result: DataOpsEmptyRunResult };
    expect(
      trail()
        .slice(before)
        .map((e) => [e.action, e.module, e.surface, e.orgAlias, e.details['runId']]),
    ).toEqual([['cleanup_delete', 'dataops', 'cli', 'DEV', answer.result.runId]]);
  });

  it('dates from its first write the entry of an emptying, and that of its undo', async () => {
    // Dated at their end alone, neither said when it had begun to write.
    const h = harness();
    const trail = () => diskAuditTrail(auditTrailFolderOf(), () => undefined).read();
    const before = trail().length;
    const ran = await h.run('--target', 'DEV', '--objects', 'Contact', '--yes', '--json');
    const { result } = JSON.parse(ran.stdout) as { result: DataOpsEmptyRunResult };
    const undone = await h.run('--target', 'DEV', '--undo', result.runId, '--yes', '--json');

    expect([ran.code, undone.code]).toEqual([0, 0]);
    const entries = trail().slice(before);
    expect(entries.map((entry) => entry.action).sort()).toEqual(['cleanup_delete', 'empty_undo']);
    for (const entry of entries) {
      expect(Date.parse(String(entry.details['startedAt']))).toBeLessThanOrEqual(
        Date.parse(entry.timestamp),
      );
    }
  });

  it('gives in --json every request its dry run and its run sent, under what the estimate priced', async () => {
    const h = harness({ org: withEmptyObjects() });

    const { code, stdout } = await h.run(
      '--target',
      'DEV',
      '--org',
      '--yes',
      '--accept-no-undo',
      '--json',
    );

    expect(code).toBe(3);
    const answer = JSON.parse(stdout) as {
      apiRequests: { estimate: number; sent: number };
      result: DataOpsEmptyRunResult;
    };
    expect(answer.apiRequests.sent).toBe(h.org.requestsSent());
    expect(answer.apiRequests.sent).toBeLessThanOrEqual(answer.apiRequests.estimate);
    expect(answer.result.requestsSent).toBeLessThan(answer.apiRequests.sent);
  });

  it('prints the passes that moved or met a refusal, and how many found nothing, the JSON keeping every one', async () => {
    const h = harness({ org: withEmptyObjects() });

    const { stdout, stderr } = await h.run(
      '--target',
      'DEV',
      '--org',
      '--yes',
      '--accept-no-undo',
      '--json',
    );

    const answer = JSON.parse(stdout) as { result: DataOpsEmptyRunResult };
    const still = answer.result.passes.filter(
      (pass) => pass.deleted + pass.gone + pass.refused + (pass.notReached ?? 0) === 0,
    );
    expect(still.length).toBeGreaterThan(0);
    expect(stderr).not.toMatch(/deleted 0\n/);
    expect(stderr).toContain(
      `and ${still.length} object(s) whose pass found nothing to delete (--json lists them)`,
    );
    const refused = answer.result.passes.find((pass) => pass.refused > 0);
    expect(refused).toBeDefined();
    expect(stderr).toMatch(new RegExp(`^  ${refused?.objectApiName} +deleted`, 'm'));
  });

  it('refuses, exit 1, records no undo would bring back until --accept-no-undo, the flag named', async () => {
    const h = harness();

    const refused = await h.run('--target', 'DEV', '--objects', 'Account,Case', '--yes', '--json');

    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.stdout)).toMatchObject({ refused: { code: 'NO_UNDO' } });
    expect(refused.stderr).toContain('(--accept-no-undo accepts it)');
    expect(h.org.sent).toEqual([]);
    expect(h.sent.map((request) => request.type)).toEqual(['dataops:empty:preview']);
  });

  it('refuses, exit 1, an org others changed in the last hour until --accept-people-active, each by Id, never by name', async () => {
    const org = new MemoryEmptyOrg(emptySalesSpecs());
    org.memory.add(
      'User',
      { Id: fakeId('005', 77), Name: 'Ada Example' },
      '2026-01-01T00:00:00.000Z',
    );
    org.memory.edit('Contact', SALES.contactAlone, { Title: 'x' }, fakeId('005', 77));
    const h = harness({ org });

    const dry = await h.run('--target', 'DEV', '--objects', 'Contact', '--dry-run', '--json');
    expect(dry.code).toBe(1);
    expect(JSON.parse(dry.stdout)).toMatchObject({
      wouldBeRefusedCodes: ['PEOPLE_ACTIVE'],
      // Eighteen characters, as every other id the org gives over the API.
      peopleActive: { people: 1, who: [{ userId: fakeId('005', 77), records: 1 }] },
    });
    expect(fakeId('005', 77)).toHaveLength(18);
    expect(dry.stderr).toContain(`user ${fakeId('005', 77)}: 1 record(s), the last changed at`);
    expect(dry.stdout + dry.stderr).not.toContain('Ada Example');
    expect(org.sent).toEqual([]);

    // Read again once accepted, after the change: one made from then on stays.
    org.advance(1_000);
    const ran = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Contact',
      '--accept-people-active',
      '--yes',
      '--json',
    );
    expect(ran.code).toBe(0);
    expect(JSON.parse(ran.stdout)).toMatchObject({ result: { status: 'success' } });
    expect(org.live('Contact')).toEqual([]);
  });

  it('refuses, exit 1, a delete for good the user has no Bulk API Hard Delete for, and sends nothing', async () => {
    const h = harness();

    const { code, stdout } = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Contact',
      '--hard-delete',
      '--yes',
      '--json',
    );

    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'HARD_DELETE_NOT_PERMITTED' } });
    expect(h.org.sent).toEqual([]);
    expect(h.org.live('Contact')).toHaveLength(3);
  });

  it('deletes for good with the right, and offers no undo', async () => {
    const h = harness({ org: new MemoryEmptyOrg(emptySalesSpecs(), { hardDelete: true }) });

    const { code, stdout, stderr } = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Contact',
      '--hard-delete',
      '--yes',
      '--json',
    );

    expect(code).toBe(0);
    const { result } = JSON.parse(stdout) as { result: DataOpsEmptyRunResult };
    expect(result).toMatchObject({ hard: true, undo: { offered: false, why: 'hard' } });
    expect(h.org.sent.map((sent) => sent.via)).toEqual(['hardDelete']);
    expect(stderr).toContain('no undo: it deleted for good');

    const dry = await h.run('--target', 'DEV', '--undo', result.runId, '--dry-run', '--json');
    expect(dry.code).toBe(1);
    expect(JSON.parse(dry.stdout)).toMatchObject({ refused: { code: 'UNDO_UNAVAILABLE' } });
    const undo = await h.run('--target', 'DEV', '--undo', result.runId, '--yes', '--json');
    expect(undo.code).toBe(1);
    expect(JSON.parse(undo.stdout)).toMatchObject({ refused: { code: 'UNDO_UNAVAILABLE' } });
  });

  it('refuses what fires unaccepted, exit 1, every refusal said', async () => {
    const h = harness({
      automation: (objects) => ({
        ...nothingFires(objects),
        objects: [
          {
            objectApiName: 'Contact',
            flows: [
              {
                apiName: 'Guard_Delete',
                label: 'Guard Delete',
                timing: 'beforeSave' as const,
                startsOn: 'delete' as const,
                condition: 'read' as const,
                permissions: [],
              },
            ],
            triggers: [],
          },
        ],
      }),
    });

    const { code, stdout } = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Contact',
      '--yes',
      '--json',
    );

    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'AUTOMATION_NOT_ACCEPTED' } });
    expect(h.org.sent).toEqual([]);

    // Its session ended meanwhile, that is what refused it: the accord asked
    // for would have been refused again.
    noteRefusedSession({ org: 'DEV', alias: 'DEV', renewal: sessionRenewedWords('DEV') });
    onTestFinished(forgetRefusedSessions);
    const ended = await h.run('--target', 'DEV', '--objects', 'Contact', '--yes', '--json');

    expect(ended.code).toBe(1);
    expect(JSON.parse(ended.stdout)).toMatchObject({
      refused: { code: 'SESSION_REFUSED' },
      alsoRefused: [{ code: 'AUTOMATION_NOT_ACCEPTED' }],
    });
    expect(ended.stderr).toContain('refused (SESSION_REFUSED): DEV stopped taking');
  });
});

describe('sandforge-empty: a stop, its resume and its undo', () => {
  it('stops at a SIGHUP as at Ctrl-C, exits 129, and says a second signal ends it, where nobody is there to press Ctrl-C', async () => {
    const h = harness();
    h.org.beforeDelete = (_via, objectApiName) => {
      if (objectApiName === 'Contact') {
        h.org.beforeDelete = undefined;
        process.emit('SIGHUP');
      }
    };

    const stopped = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Contact,Opportunity',
      '--yes',
      '--json',
    );

    expect(stopped.code).toBe(129);
    expect(stopped.stderr).toContain(
      'interrupted: the run stops before its next call or job, and keeps its journal: --resume ' +
        'takes it up, --undo brings back what it deleted (a second signal ends it at once)\n',
    );
    expect(stopped.stderr).not.toContain('Ctrl-C again');
  });

  it('stops at Ctrl-C before its next call, exits 130, and --resume takes it up', async () => {
    const h = harness();
    h.org.beforeDelete = (_via, objectApiName) => {
      if (objectApiName === 'Contact') {
        h.org.beforeDelete = undefined;
        process.emit('SIGINT');
      }
    };

    const stopped = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Contact,Opportunity',
      '--yes',
      '--json',
    );

    expect(stopped.code).toBe(130);
    const { result } = JSON.parse(stopped.stdout) as { result: DataOpsEmptyRunResult };
    expect(result.status).toBe('cancelled');
    expect(stopped.stderr).toContain('interrupted: the run stops before its next call or job');
    expect(stopped.stderr).toContain(`--resume ${result.runId} --yes takes it up`);
    expect(h.org.live('Contact')).toEqual([]);
    expect(h.org.live('Opportunity')).toContain(SALES.opportunityAlone);

    // A new emptying is refused while it is open.
    const blocked = await h.run('--target', 'DEV', '--objects', 'Case', '--yes', '--json');
    expect(blocked.code).toBe(1);
    expect(JSON.parse(blocked.stdout)).toMatchObject({ refused: { code: 'OPEN_RUN' } });

    const resumed = await h.run('--target', 'DEV', '--resume', result.runId, '--yes', '--json');

    expect(resumed.code).toBe(0);
    const taken = JSON.parse(resumed.stdout) as {
      result: DataOpsEmptyRunResult;
      apiRequests: { estimate: number; sent: number };
    };
    expect(taken.result).toMatchObject({ runId: result.runId, resumed: true, status: 'success' });
    expect(h.org.live('Opportunity')).toEqual([]);
    // Priced as a run is: its JSON gave what it sent alone.
    expect(taken.apiRequests.sent).toBeGreaterThan(0);
    expect(taken.apiRequests.estimate).toBeGreaterThanOrEqual(taken.apiRequests.sent);
  });

  it('brings back with --undo what the run deleted, named by its journal’s folder', async () => {
    const h = harness();
    const ran = await h.run('--target', 'DEV', '--objects', 'Contact', '--yes', '--json');
    const { result } = JSON.parse(ran.stdout) as { result: DataOpsEmptyRunResult };
    const [orgKey] = readdirSync(h.journalRoot);
    const folder = join(h.journalRoot, orgKey ?? '', result.runId);

    const { code, stdout, stderr } = await h.run(
      '--target',
      'DEV',
      '--undo',
      folder,
      '--yes',
      '--json',
    );

    expect(code).toBe(0);
    const undone = JSON.parse(stdout) as {
      action: string;
      result: DataOpsEmptyUndoResult;
      apiRequests: { estimate: number; sent: number };
    };
    expect(undone.action).toBe('undo');
    expect(undone.result.status).toBe('success');
    expect(h.org.live('Contact')).toHaveLength(3);
    expect(stderr).toContain(`undid the emptying ${result.runId} of DEV: success`);
    // Read live, an undo's JSON gave what it sent, and no estimate above it.
    expect(undone.apiRequests.sent).toBeGreaterThan(0);
    expect(undone.apiRequests.estimate).toBeGreaterThanOrEqual(undone.apiRequests.sent);
  });

  it('refuses --undo, exit 1, while the org may still be running a delete that got no answer, and gives the time to ask again', async () => {
    const h = harness();
    vi.spyOn(h.org, 'destroy').mockRejectedValue(new Error('socket hang up'));
    const ran = await h.run('--target', 'DEV', '--objects', 'Contact', '--yes', '--json');
    const { result } = JSON.parse(ran.stdout) as { result: DataOpsEmptyRunResult };
    expect([ran.code, result.undo]).toEqual([1, { offered: true }]);

    const undone = await h.run('--target', 'DEV', '--undo', result.runId, '--yes', '--json');

    expect(undone.code).toBe(1);
    expect(undone.stderr).toContain('refused (RUN_WRITING): The emptying');
    expect(JSON.parse(undone.stdout)).toMatchObject({
      refused: { code: 'RUN_WRITING', retryAt: expect.stringMatching(/^\d{4}-/) },
    });
  });

  it('names with --undo the flag that settles a job the org would not let be read, and goes with it', async () => {
    const JOB = '750000000000001AAA';
    const h = harness();
    const broken = vi.spyOn(h.org, 'destroy').mockRejectedValue(new Error('socket hang up'));
    const ran = await h.run('--target', 'DEV', '--objects', 'Contact', '--yes', '--json');
    broken.mockRestore();
    const { result } = JSON.parse(ran.stdout) as { result: DataOpsEmptyRunResult };
    // The journal of a run killed once its delete was a job, an hour ago.
    const [orgKey] = readdirSync(h.journalRoot);
    const file = join(h.journalRoot, orgKey ?? '', result.runId, JOURNAL_FILE);
    const anHourAgo = new Date(Date.now() - 3_600_000).toISOString();
    writeFileSync(
      file,
      readFileSync(file, 'utf8')
        .replaceAll(/^.*"call":\{"settled":true\}.*\n/gm, '')
        .replaceAll('"broke":true', `"job":"${JOB}"`)
        .replaceAll(/"call":\{"at":"[^"]*"/g, `"call":{"at":"${anHourAgo}"`),
    );
    await h.org.memory.destroy('Contact', [SALES.contact1, SALES.contact2, SALES.contactAlone]);
    const check = (): Promise<never> =>
      Promise.reject(new Error('INSUFFICIENT_ACCESS: not your job'));
    Object.assign(h.org, { ingestJobs: { bulk2: { job: () => ({ check }) } } });
    const undo = ['--target', 'DEV', '--undo', result.runId, '--yes', '--json'];

    const waits = await h.run(...undo);

    expect(waits.code).toBe(1);
    expect(waits.stderr).toContain(`--accept-unread-job ${JOB} says so to every command`);
    expect(JSON.parse(waits.stdout)).toMatchObject({
      refused: { code: 'RUN_WRITING', unreadJobs: [JOB] },
    });

    const undone = await h.run(...undo, '--accept-unread-job', JOB);
    rmSync(join(dirname(storageWrittenDirOf()), JOBS_SETTLED_FOLDER), {
      recursive: true,
      force: true,
    });

    expect(undone.code).toBe(0);
    expect(h.org.live('Contact')).toHaveLength(3);
  });

  it.each([
    [['--resume', 'em-20261112-100000-ab12', '--yes']],
    [['--undo', 'em-20261112-100000-ab12', '--dry-run']],
    [['--objects', 'Contact', '--yes']],
  ])('refuses --accept-unread-job, exit 2, beside %j', async (line) => {
    const h = harness();
    const { code, stderr } = await h.run(
      '--target',
      'DEV',
      ...line,
      '--accept-unread-job',
      '750000000000001AAA',
    );
    expect([code, stderr]).toEqual([
      2,
      expect.stringContaining('--accept-unread-job goes with --undo <run> --yes'),
    ]);
    expect(h.sent).toEqual([]);
  });

  it('names with --undo what its preview said no undo would bring back, once the run went through', async () => {
    const h = harness();
    const ran = await h.run(
      '--target',
      'DEV',
      '--objects',
      'Account,Contact,Case,Order',
      '--accept-no-undo',
      '--yes',
      '--json',
    );
    const { result } = JSON.parse(ran.stdout) as { result: DataOpsEmptyRunResult };

    const { code, stdout, stderr } = await h.run(
      '--target',
      'DEV',
      '--undo',
      result.runId,
      '--yes',
      '--json',
    );

    expect(code).toBe(3);
    const undone = JSON.parse(stdout) as { result: DataOpsEmptyUndoResult };
    expect(undone.result.previewedLost?.length).toBeGreaterThan(0);
    expect(stderr).toContain('not brought back, as the preview said Undo could not:');
    expect(stderr).toMatch(
      / {2}Case before Account \(AccountId\): they are deleted before a record they name: 1/,
    );
  });

  it('refuses, exit 1, a resume of a run that is not the org’s last one stopped part way', async () => {
    const h = harness();

    const { code, stdout } = await h.run(
      '--target',
      'DEV',
      '--resume',
      'em-20261113-101500-ab12',
      '--yes',
      '--json',
    );

    expect(code).toBe(1);
    expect(JSON.parse(stdout)).toMatchObject({ refused: { code: 'RUN_GONE' } });
    expect(h.org.sent).toEqual([]);
  });
});
