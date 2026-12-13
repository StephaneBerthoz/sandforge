import { afterEach, describe, expect, it, vi } from 'vitest';
import * as nodeFs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Each read a load makes of its sas before it writes, made to fail in turn:
 * the mapping, the folder's list, a journal. Read twice, a journal that could
 * not be read the first time was no load and no call, the second read found
 * it, and between the two the load was let go on.
 */

/** The read to fail, by the file or folder it reads; each read of a journal counted. */
const failing = vi.hoisted(() => ({
  readFile: undefined as string | undefined,
  /** How many reads of `readFile` fail, the first ones; every one unless set. */
  times: Number.POSITIVE_INFINITY,
  readdir: undefined as string | undefined,
  journalReads: 0,
}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const busy = (what: string): Error =>
    Object.assign(new Error(`EBUSY: resource busy or locked, ${what}`), { code: 'EBUSY' });
  return {
    ...actual,
    readFile: (async (file: string, ...rest: unknown[]) => {
      if (String(file).endsWith('.ndjson')) failing.journalReads++;
      if (
        failing.readFile !== undefined &&
        String(file) === failing.readFile &&
        failing.times > 0
      ) {
        failing.times--;
        throw busy(`open '${String(file)}'`);
      }
      return (actual.readFile as (...args: unknown[]) => unknown)(file, ...rest);
    }) as typeof actual.readFile,
    readdir: (async (dir: string, ...rest: unknown[]) => {
      if (failing.readdir !== undefined && String(dir) === failing.readdir) {
        throw busy(`scandir '${String(dir)}'`);
      }
      return (actual.readdir as (...args: unknown[]) => unknown)(dir, ...rest);
    }) as typeof actual.readdir,
  };
});

import { SasPathGuard, findRepoRoot } from './SasPathGuard.js';
import { SasReferenceIdMappingStore } from './SasReferenceIdMappingStore.js';
import { FROZEN_EARLIER_LOAD_OPEN, refuseOnEarlierLoadOpen } from './earlierLoadOpen.js';

const repoRoot = findRepoRoot(process.cwd());
const dirs: string[] = [];
afterEach(() => {
  failing.readFile = undefined;
  failing.times = Number.POSITIVE_INFINITY;
  failing.readdir = undefined;
  failing.journalReads = 0;
  for (const dir of dirs.splice(0)) nodeFs.rmSync(dir, { recursive: true, force: true });
});

/** A process that is not running: the window whose load was killed. */
const GONE = 2_147_483_646;
const STARTED = '2026-09-24T11:00:00.000Z';

/** A sas holding a mapping of a load before, and the journal of a load killed during a call. */
function sasWithAKilledLoad(): { dir: string; journal: string; mapping: string } {
  const dir = nodeFs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-store-reads-'));
  dirs.push(dir);
  const mapping = path.join(dir, 'referenceid-mapping.org-dev.json');
  nodeFs.writeFileSync(
    mapping,
    JSON.stringify({
      version: 1,
      orgId: 'org-dev',
      updatedAt: '2026-09-24T10:02:00.000Z',
      mapping: { 'Account-000001': '001XX00000AbCdEAAA' },
      created: [{ objectApiName: 'Account', referenceIds: ['Account-000001'] }],
      load: { startedAt: '2026-09-24T10:00:00.000Z', endedAt: '2026-09-24T10:02:00.000Z' },
    }),
  );
  const journal = path.join(dir, `referenceid-mapping.org-dev.load-${Date.parse(STARTED)}.ndjson`);
  nodeFs.writeFileSync(
    journal,
    [
      { journal: { startedAt: STARTED, pid: GONE } },
      {
        at: '2026-09-24T11:00:05.000Z',
        object: 'Account',
        created: [['Account-000002', '001XX00000FgHiJAAA']],
      },
      { at: '2026-09-24T11:00:09.000Z', object: 'Contact', sending: 150 },
    ]
      .map((line) => `${JSON.stringify(line)}\n`)
      .join(''),
  );
  return { dir, journal, mapping };
}

const storeOf = (dir: string) =>
  new SasReferenceIdMappingStore(dir, { guard: new SasPathGuard(repoRoot), orgId: 'org-dev' });

describe('what a load reads of its sas before it writes', () => {
  it('reads each journal once, and names the call', async () => {
    const { dir } = sasWithAKilledLoad();

    const { stopped } = await storeOf(dir).openCalls();

    expect(stopped).toMatchObject([{ call: { objectApiName: 'Contact', rows: 150 } }]);
    expect(failing.journalReads).toBe(1);
  });

  it.each([
    ['the mapping', 'mapping'],
    ['the folder', 'dir'],
    ['the journal', 'journal'],
  ] as const)('refuses the load when %s cannot be read', async (_name, which) => {
    const sas = sasWithAKilledLoad();
    if (which === 'dir') failing.readdir = sas.dir;
    else failing.readFile = sas[which];
    // Once, as a file another process holds a moment: read twice, the journal
    // that failed the first time was no load, and the second read found its
    // call no load's.
    failing.times = 1;
    if (which === 'dir') failing.times = Number.POSITIVE_INFINITY;

    const refused: unknown = await refuseOnEarlierLoadOpen(storeOf(sas.dir), 'TGT').catch(
      (err: unknown) => err,
    );
    expect(refused).toMatchObject({ code: FROZEN_EARLIER_LOAD_OPEN });
    expect((refused as Error).message).toContain('could not be read');
  });
});
