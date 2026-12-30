import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readOrgInventory } from '../src/modules/audit/orgInventory.js';
import { killedLoadJournal, takenBackLoad } from '../src/modules/audit/orgInventory.fixtures.js';
import { SasPathGuard, findRepoRoot } from '../src/modules/frozendataset/SasPathGuard.js';
import { loadCallAloneWords } from './loadCallAlone.js';
import { runsLeftSettled } from './mcpOrientation.js';
import { ANY_ORG } from './mcpWriteOrgs.js';
import { leftExitCode, leftJson } from './sandforge-audit.js';

/*
 * What `runs_left` says, from the real inventory and the real `--json` of
 * `audit --left`, of a Frozen load killed during its first call: it said a
 * --sweep-list settles its call, which no sweep can check, once the command
 * line and the panel no longer did.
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
    'linux',
  );
  if (!settled) throw new Error('runs_left read no inventory');
  return settled;
}

describe('runs_left, a Frozen load nothing of which dates its call', () => {
  it('says of the call of a load killed during its first what the audit says, never a --sweep-list', async () => {
    killedLoadJournal(sas, ORG, '2026-12-01T10:00:00.000Z', [
      { at: '2026-12-01T10:02:00.000Z', object: 'Contact', sending: 150 },
    ]);

    const settled = await runsLeft();

    const said = settled.added.join('\n');
    expect(said).toContain(
      `  It ${loadCallAloneWords({ rows: 150, objectApiName: 'Contact', at: '2026-12-01T10:02:00.000Z' }, false)}.`,
    );
    expect(said).not.toContain('--sweep-list');
    expect(said).toContain('Left: 1 run(s), 0 record(s).');
    expect(settled.takeBack).toEqual([
      expect.objectContaining({ module: 'frozen', line: expect.stringContaining('--preview') }),
    ]);
  });

  it('says of the open call of a load taken back whole what the audit says, never a --sweep-list', async () => {
    const call = { objectApiName: 'Contact', rows: 150, at: '2026-12-03T07:59:30.000Z' };
    takenBackLoad(sas, ORG, call);

    const said = (await runsLeft()).added.join('\n');

    expect(said).toContain(`  It ${loadCallAloneWords(call, true)}.`);
    expect(said).not.toContain('--sweep-list');
  });

  it('says of the call of a load that kept the target’s clock the sweep that takes it, in a terminal', async () => {
    // The load's date: that of its last call, as its card names it.
    const loadedAt = '2026-12-01T10:02:00.000Z';
    killedLoadJournal(sas, ORG, '2026-12-01T10:00:00.000Z', [
      { clock: { at: '2026-12-01T10:01:59.000Z', ahead: 0 } },
      { at: '2026-12-01T10:02:00.000Z', object: 'Contact', sending: 150 },
    ]);

    const said = (await runsLeft()).added.join('\n');

    const call = {
      rows: 150,
      objectApiName: 'Contact',
      at: loadedAt,
      loadedAt,
    };
    expect(said).toContain(
      `  It ${loadCallAloneWords(call, false)}, in a terminal: no tool of this server sweeps.`,
    );
    expect(said).toContain(`--loaded-at ${loadedAt} --sweep-list`);
    expect(said).not.toContain('--accept-unread-call');
  });
});
