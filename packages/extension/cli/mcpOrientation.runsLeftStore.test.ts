import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readOrgInventory } from '../src/modules/audit/orgInventory.js';
import { fakeId, runFile, savedConfigFolder } from '../src/modules/audit/orgInventory.fixtures.js';
import { SasPathGuard, findRepoRoot } from '../src/modules/frozendataset/SasPathGuard.js';
import { typedWord } from './invocation.js';
import { removalOfLine, runsLeftSettled } from './mcpOrientation.js';
import { ANY_ORG } from './mcpWriteOrgs.js';
import { leftExitCode, leftJson } from './sandforge-audit.js';

/*
 * What `runs_left` says, from the real inventory and the real `--json` of
 * `audit --left`, of a Sync run of a saved configuration, whose line names
 * its --store: it read that line as no removal, offered no call, and said no
 * tool of this server takes the run back, where `run_remove` takes a store.
 */

const ORG = '00D000000000001AAA';
const NOW = Date.parse('2026-12-04T12:00:00.000Z');

let dir: string;
let journal: string;
let sas: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-runs-left-'));
  journal = join(dir, 'journal');
  sas = join(dir, 'sas');
  for (const folder of [journal, sas, join(dir, 'leases')]) mkdirSync(folder, { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** What runs_left adds to the audit's `--json` of the org, on Linux. */
async function runsLeft() {
  const inventory = await readOrgInventory(
    {
      panelIds: [],
      organizationId: ORG,
      formerOrganizationIds: [],
      names: ['TGT'],
      lineAlias: 'TGT',
    },
    {
      journalRoot: journal,
      sasDirs: [sas],
      muteLeasesDir: join(dir, 'leases'),
      trail: [],
      now: () => NOW,
      checks: { isAlive: () => false, bootedAt: () => 0, now: () => NOW },
      guard: new SasPathGuard(findRepoRoot(process.cwd())),
    },
  );
  const settled = runsLeftSettled(
    'TGT',
    leftExitCode(inventory),
    leftJson(inventory, 'TGT'),
    ANY_ORG,
    // The inventory writes its lines as the machine it runs on types a word.
    process.platform,
  );
  if (!settled) throw new Error('runs_left read no inventory');
  return settled;
}

describe('runs_left, a Sync run of a saved configuration', () => {
  it('offers run_remove with the store the line names, a folder with a space', async () => {
    const store = join(dir, 'kept elsewhere');
    savedConfigFolder(store, ['cfg-accounts']);
    const file = runFile(
      journal,
      'sync-runs',
      'sandforge-sync-1',
      {
        targetOrgId: ORG,
        targetAlias: 'TGT',
        targetOrganizationId: ORG,
        configId: 'cfg-accounts',
        configStore: store,
      },
      [['Account', [fakeId('001', 1)]]],
    );

    const settled = await runsLeft();

    expect(settled.takeBack).toEqual([
      {
        runId: 'sandforge-sync-1',
        module: 'sync',
        preview: {
          name: 'run_remove',
          arguments: { module: 'sync', org: 'TGT', run: file, preview: true },
        },
        remove: {
          name: 'run_remove',
          arguments: { module: 'sync', org: 'TGT', run: file, store, confirm: 'TGT' },
        },
      },
    ]);
    expect(settled.added.join('\n')).toContain(
      `  run_remove with module "sync", org "TGT", run "${file}" and store "${store}" and ` +
        'preview: true says what its removal would give back, bring back and delete, writing ' +
        'nothing; the same call with confirm "TGT" in place of preview takes it back',
    );
    expect(settled.added.join('\n')).not.toContain(
      'No tool of this server deletes or gives back what it left',
    );
  });

  it('says to give the store of a run whose file names no folder, and gives none it does not know', async () => {
    runFile(
      journal,
      'sync-runs',
      'sandforge-sync-1',
      {
        targetOrgId: ORG,
        targetAlias: 'TGT',
        targetOrganizationId: ORG,
        configId: 'cfg-accounts',
      },
      [['Account', [fakeId('001', 1)]]],
    );

    const settled = await runsLeft();

    expect(settled.takeBack[0]?.remove?.arguments).not.toHaveProperty('store');
    expect(settled.added.join('\n')).toContain(
      'give store with confirm, the folder that configuration is kept in now, as the person ' +
        'using you names it',
    );
  });

  it('reads the store of a line back as typedWord wrote it, on POSIX and on Windows, beside the switches', () => {
    const file = '/j/sync-runs/sandforge-sync-1.ndjson';
    for (const platform of ['linux', 'win32'] as const) {
      const store = platform === 'win32' ? 'C:\\stores\\kept "x" elsewhere' : "/stores/o'q kept";
      const line =
        `sandforge sync --remove ${typedWord(file, platform)} --target TGT ` +
        `--store ${typedWord(store, platform)}  --sweep-list`;
      expect(removalOfLine(line, platform), platform).toEqual({
        run: file,
        target: 'TGT',
        switches: ['--sweep-list'],
        store,
      });
    }
    expect(
      removalOfLine(`sandforge sync --remove ${file} --target TGT --store 'unclosed`, 'linux'),
    ).toBeUndefined();
    expect(removalOfLine(`sandforge sync --remove ${file} --target TGT --st0re`, 'linux')).toBe(
      undefined,
    );
  });
});
