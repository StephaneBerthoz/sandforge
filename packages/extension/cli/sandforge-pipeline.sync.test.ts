import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));
vi.mock('./sandforge-clone.js', async (original) => ({
  ...(await original<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: vi.fn(),
}));
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => ({
  ...(await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>()),
  removalOrg: vi.fn(),
}));
vi.mock('../src/core/connection/ConnectionHelper.js', async (original) => ({
  ...(await original<typeof import('../src/core/connection/ConnectionHelper.js')>()),
  getJsforceConnection: vi.fn(),
}));

import { readOrgInventory } from '../src/modules/audit/orgInventory.js';
import { nodeSyncRunCreations } from '../src/modules/sync/SyncRunCreations.js';
import { typedWord } from './invocation.js';
import { main as syncMain } from './sandforge-sync.js';
import { runInProcess } from './testing/envWorld.js';
import { PipelineWorld, WORLD_TARGET_ID, step } from './testing/pipelineWorld.js';

/*
 * A pipeline's Sync step, run where VS Code is not: the Sync page's handler,
 * hosted by the command line, builds its engine through the orchestrator
 * factory the extension's services declare. Without it, the dry run and the
 * run both failed "this.deps.services.syncOrchestrator is not a function",
 * and no pipeline with a Sync ran from a terminal, a schedule or a CI.
 */

let dir: string;
let journalBefore: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-pipeline-sync-'));
  journalBefore = process.env['SANDFORGE_JOURNAL_DIR'];
  process.env['SANDFORGE_JOURNAL_DIR'] = join(dir, 'journal');
});
afterEach(() => {
  if (journalBefore === undefined) delete process.env['SANDFORGE_JOURNAL_DIR'];
  else process.env['SANDFORGE_JOURNAL_DIR'] = journalBefore;
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const UAT = { alias: 'UAT', organizationId: WORLD_TARGET_ID };
const SOURCE = { alias: 'SRC', organizationId: '00D000000000008SRC' };

const ORGS = {
  'reg-uat': {
    alias: 'UAT',
    organizationId: WORLD_TARGET_ID,
    kind: 'sandbox' as const,
    staging: false,
  },
  'reg-src': {
    alias: 'SRC',
    organizationId: '00D000000000008SRC',
    kind: 'sandbox' as const,
    staging: false,
  },
};

/** A Sync configuration as the editor stores it: the accounts of SRC inserted into UAT. */
const ACCOUNTS_SYNC = {
  id: 'cfg-accounts',
  name: 'Accounts',
  description: '',
  sourceOrgId: 'reg-src',
  targetOrgId: 'reg-uat',
  direction: 'source_to_target',
  mode: 'full',
  objects: [
    {
      objectApiName: 'Account',
      operation: 'insert',
      batchSize: 200,
      fieldMappings: [],
      transformRules: [],
      excludedFields: [],
      addOnFields: [],
      insertOrder: 0,
    },
  ],
  conflictStrategy: 'source_wins',
  enableRollback: false,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
};

interface RunAnswer {
  status: string;
  dryRun?: boolean;
  steps: Array<{
    name: string;
    status: string;
    summary?: string;
    error?: string;
    output?: Record<string, unknown>;
    takeBack?: string;
  }>;
}

describe('sandforge pipeline, a Sync step', () => {
  function syncFile(world: PipelineWorld): string {
    return world.file({
      orgs: ORGS,
      steps: [step('s1', 'Push accounts', 'sync', { configId: ACCOUNTS_SYNC.id })],
      syncConfigs: { [ACCOUNTS_SYNC.id]: ACCOUNTS_SYNC },
    });
  }

  it('simulates in a dry run, writing nothing', async () => {
    const world = new PipelineWorld(dir, [UAT, SOURCE]);
    world.env.copyIn('Account', [{ Name: 'Held one' }, { Name: 'Held two' }]);
    const file = syncFile(world);

    const run = await world.run(['run', '--file', file, '--dry-run', '--json']);

    expect(run.stderr).not.toContain('is not a function');
    const answer = JSON.parse(run.stdout) as RunAnswer;
    expect(answer.steps[0]).toMatchObject({ name: 'Push accounts', status: 'completed' });
    expect(answer.steps[0]?.output?.['dryRun']).toBe(true);
    expect(answer.steps[0]?.summary).toBe(
      'Would sync "Accounts" into UAT: 2 to create, 0 to update, 0 to delete, 0 skipped and 0 ' +
        'refused of 2 read. Nothing was written.',
    );
    expect(run.code).toBe(0);
    expect(world.env.records('Account')).toHaveLength(2);
  });

  it('writes in a run, and prints the line that takes the run back', async () => {
    const world = new PipelineWorld(dir, [UAT, SOURCE]);
    world.env.copyIn('Account', [{ Name: 'Held one' }, { Name: 'Held two' }]);
    const file = syncFile(world);

    const run = await world.run(['run', '--file', file, '--json']);

    expect(run.stderr).not.toContain('is not a function');
    const answer = JSON.parse(run.stdout) as RunAnswer;
    expect(answer.steps[0]).toMatchObject({
      name: 'Push accounts',
      status: 'completed',
      summary: 'Synced "Accounts" into UAT: 2 records written, 0 failed and 0 skipped of 2 read.',
    });
    expect(run.code).toBe(0);
    expect(world.env.records('Account')).toHaveLength(4);
    expect(answer.steps[0]?.takeBack).toMatch(/--remove \S+ --target UAT --store /);

    // Its file names the folder too: `audit --left` gives the same line, where
    // it said that the run's configuration was in a folder nobody had named.
    const [kept] = await nodeSyncRunCreations(join(dir, 'journal')).list();
    expect(kept?.configId).toBe(ACCOUNTS_SYNC.id);
    const store = kept?.configStore ?? '';
    expect(answer.steps[0]?.takeBack?.endsWith(` --store ${typedWord(store)}`)).toBe(true);
    const { rows } = await readOrgInventory(
      {
        panelIds: [],
        organizationId: WORLD_TARGET_ID,
        formerOrganizationIds: [],
        names: ['UAT'],
        lineAlias: 'UAT',
      },
      {
        journalRoot: join(dir, 'journal'),
        sasDirs: [],
        muteLeasesDir: join(dir, 'mute-leases'),
        trail: [],
      },
    );
    const row = rows.find(({ module }) => module === 'sync');
    expect(row?.takeBack.command?.words).toEqual(expect.arrayContaining(['--store', store]));
    expect(row).not.toHaveProperty('configurationUntold');
  });

  it('is taken back by the lines it prints after an Anonymize of what it wrote: the restore, then its removal, as printed', async () => {
    // Every org's connection is the memory org's: the two accounts read are
    // written beside themselves, and the masking writes over all four.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-11-20T02:00:00.000Z'));
    try {
      const world = new PipelineWorld(dir, [UAT, SOURCE]);
      const held = world.env.copyIn('Account', [{ Name: 'Held one' }, { Name: 'Held two' }]);
      // Each write over a record a few seconds on, as an org dates them.
      world.env.onUpdate = () => vi.setSystemTime(Date.now() + 5_000);
      const names = {
        id: 'mask-account-names',
        name: 'Account names',
        description: '',
        complianceFramework: 'custom',
        rules: [
          {
            fieldPattern: 'Account.Name',
            ruleType: 'mask',
            config: { maskKeepLast: 2 },
            description: '',
          },
        ],
        saved: true,
        createdAt: '2026-11-01T00:00:00.000Z',
      };
      const file = world.file({
        orgs: ORGS,
        steps: [
          step('s1', 'Push accounts', 'sync', { configId: ACCOUNTS_SYNC.id }),
          step('s2', 'Mask', 'anonymize', {
            orgId: 'reg-uat',
            templateId: names.id,
            object: 'Account',
          }),
        ],
        syncConfigs: { [ACCOUNTS_SYNC.id]: ACCOUNTS_SYNC },
        maskingTemplates: { [names.id]: names },
      });

      const run = await world.run(['run', '--file', file, '--yes', '--json']);

      expect(run.code).toBe(0);
      const block = run.stderr.split('\n');
      const from = block.indexOf('To undo this run, deleting what it created, in this order:');
      const [restoreLine = '', syncLine = ''] = block
        .slice(from + 1, from + 3)
        .map((line) => line.trim());
      expect(restoreLine).toMatch(/sandforge-dataops\.ts anonymize --org UAT --restore \S+$/);
      expect(syncLine).toMatch(
        /sandforge-sync\.ts --remove \S+ --target UAT --store \S+ --include-changed$/,
      );
      // As a shell reads the line: a path quoted for its spaces, or on
      // Windows for its backslashes, is one word, without its quotes.
      const argsOf = (line: string, from: string): string[] => {
        const words = [...line.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map(
          (word) => word[1] ?? word[2] ?? word[3] ?? '',
        );
        return words.slice(words.indexOf(from));
      };

      const restore = await world.env.runner(
        'sandforge-dataops',
        [...argsOf(restoreLine, 'anonymize'), '--yes'],
        new AbortController().signal,
      );
      expect(restore.code).toBe(0);
      const syncRemoval = (line: string) =>
        runInProcess(() => syncMain(['node', 'sandforge-sync.ts', ...argsOf(line, '--remove')]));
      // Without the flag, as the line was printed before: the copies kept.
      const kept = await syncRemoval(syncLine.replace(' --include-changed', ''));
      expect(kept.code).not.toBe(0);
      expect(world.env.records('Account')).toHaveLength(4);

      const removed = await syncRemoval(syncLine);

      expect(removed.code).toBe(0);
      const left = world.env.records('Account');
      expect(left.map((row) => row['Id']).sort()).toEqual([...held].sort());
      expect(left.map((row) => row['Name']).sort()).toEqual(['Held one', 'Held two']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('sandforge pipeline, a Sync step whose upsert reads two records of one key', () => {
  /*
   * Run between two scratch orgs, an upsert of leads on Email read four, two
   * of them sharing one address: the pipeline's dry run said "4 to create …
   * 0 refused", the run "2 records written, 2 failed" and nothing of why,
   * where the org had refused both twins "DUPLICATE_VALUE: Duplicate external
   * id specified" in the one call they went in. Here every org is the memory
   * org: the contacts read are upserted into it on Email, which a mapping
   * fills with their last name, which the twins share and no contact holds
   * as its address.
   */
  const TWINS_SYNC = {
    ...ACCOUNTS_SYNC,
    id: 'cfg-twins',
    name: 'Twins',
    objects: [
      {
        ...ACCOUNTS_SYNC.objects[0],
        objectApiName: 'Contact',
        operation: 'upsert',
        externalIdField: 'Email',
        fieldMappings: [
          { sourceField: 'LastName', targetField: 'LastName', type: 'direct' },
          { sourceField: 'LastName', targetField: 'Email', type: 'rename' },
        ],
      },
    ],
  };

  function twinsFile(world: PipelineWorld): string {
    world.env.copyIn('Contact', [
      { LastName: 'twin-key' },
      { LastName: 'twin-key' },
      { LastName: 'other-b' },
      { LastName: 'other-c' },
    ]);
    return world.file({
      orgs: ORGS,
      steps: [step('s1', 'Upsert contacts', 'sync', { configId: TWINS_SYNC.id })],
      syncConfigs: { [TWINS_SYNC.id]: TWINS_SYNC },
    });
  }

  const REPEATED =
    '2 record(s) carry the Email of another record of the same call: an upsert finds its ' +
    'record by its key, and the target refuses every record of a call whose key another ' +
    'carries (DUPLICATE_VALUE: Duplicate external id specified)';

  it('counts the two refused in its dry run, with the code, as its run then refuses them', async () => {
    const world = new PipelineWorld(dir, [UAT, SOURCE]);
    const file = twinsFile(world);

    const dry = await world.run(['run', '--file', file, '--dry-run', '--json']);

    const answer = JSON.parse(dry.stdout) as RunAnswer;
    // The step would fail, as its run fails: the dry run ends as the run does.
    expect(dry.code).toBe(1);
    expect(answer.steps[0]?.error).toBe(
      'Sync step "Upsert contacts" would run "Twins" into UAT and not complete: 2 to create, ' +
        `0 to update, 0 to delete, 0 skipped and 2 refused of 4 read; refused: Contact, ${REPEATED}. ` +
        'Nothing was written.',
    );
    expect(answer.steps[0]?.output?.['objects']).toEqual([
      expect.objectContaining({
        refused: 2,
        refusedFor: [expect.objectContaining({ code: 'DUPLICATE_VALUE', rows: 2 })],
      }),
    ]);
    expect(world.env.records('Contact')).toHaveLength(4);

    const run = await world.run(['run', '--file', file, '--json']);

    const ran = JSON.parse(run.stdout) as RunAnswer;
    expect(run.code).toBe(1);
    expect(ran.steps[0]?.error).toBe(
      'Sync step "Upsert contacts" ran "Twins" into UAT and did not complete: 2 records ' +
        'written, 2 failed and 0 skipped of 4 read; refused: Contact, 2 × DUPLICATE_VALUE: ' +
        'Duplicate external id specified: twin-key [Email].',
    );
    expect(ran.steps[0]?.output?.['objects']).toEqual([
      expect.objectContaining({
        success: 2,
        failed: 2,
        refusals: [
          {
            code: 'DUPLICATE_VALUE',
            fields: ['Email'],
            count: 2,
            example: 'DUPLICATE_VALUE: Duplicate external id specified: twin-key [Email]',
          },
        ],
      }),
    ]);
    expect(run.stderr).toContain('refused: Contact, 2 × DUPLICATE_VALUE');
    expect(world.env.records('Contact')).toHaveLength(6);
  });
});
