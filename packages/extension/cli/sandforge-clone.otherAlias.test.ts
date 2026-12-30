import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { main } from './sandforge-clone';
import { loadOrg, makeConn } from './sfSession.js';
import {
  ROWS,
  SOURCE_ORG,
  rootsSource,
  sentNames,
  sourceConn,
  targetConn,
} from './testing/cloneRootsWorld.js';

/*
 * What a clone keeps of its source on this machine, read again by a line that
 * names the source otherwise: the journal `--resume` takes up, the records a
 * dry run chose (`--roots-plan`). An org is the same under each of its
 * aliases, and the alias of a sandbox refreshed since names another one.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** The Organization Id of the source once refreshed. */
const REFRESHED = '00D000000000003AAA';

const ENERGY = "SELECT Id FROM Account WHERE Industry = 'Energy'";

/** The org each alias of a source reaches. */
let organizations: Record<string, string>;
let said: string[];
let folder: string;

beforeEach(() => {
  vi.clearAllMocks();
  said = [];
  organizations = { SRC: SOURCE_ORG, 'src-of-a-colleague': SOURCE_ORG };
  folder = mkdtempSync(join(tmpdir(), 'sandforge-clone-other-alias-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', folder);
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(typeof code === 'number' ? code : undefined);
  });
  const heard = (chunk: string | Uint8Array): boolean => {
    said.push(String(chunk));
    return true;
  };
  vi.spyOn(process.stdout, 'write').mockImplementation(heard);
  vi.spyOn(process.stderr, 'write').mockImplementation(heard);
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void heard(`${String(line)}\n`));
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => void heard(`${String(line)}\n`));
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: '',
    instanceUrl: `https://${alias.toLowerCase()}.example.com`,
    accessToken: 'token',
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

/** Run a clone of the Energy accounts from `source` to TGT, `stopAt` the object whose first call interrupts it. */
async function run(source: string, flags: string[], stopAt?: string) {
  let interrupted = false;
  const target = targetConn((call) => {
    if (call.name !== stopAt || interrupted) return;
    interrupted = true;
    process.emit('SIGINT', 'SIGINT');
  });
  vi.mocked(makeConn).mockImplementation(({ alias }) => {
    const organizationId = organizations[alias ?? ''];
    return organizationId === undefined
      ? target.conn
      : sourceConn(rootsSource(), undefined, organizationId);
  });
  said = [];
  const line = ['--query', ENERGY, '--source', source, '--target', 'TGT', '--skip-preflight'];
  let code: number | undefined;
  try {
    await main(['node', 'sandforge-clone.ts', ...line, ...flags]);
  } catch (err: unknown) {
    if (!(err instanceof ExitCalled)) throw err;
    code = err.code;
  }
  return { code, sent: sentNames(target.creates), said: said.join('') };
}

/** The journal of the run just stopped. */
function journalOfTheRun(): string {
  const dir = join(folder, 'forge-runs');
  const [journal] = readdirSync(dir).filter((name) => name.endsWith('.ndjson'));
  if (journal === undefined) throw new Error('the run kept no journal');
  return join(dir, journal);
}

/** `journal` as a version that did not keep which org its source was wrote it. */
function withoutItsOrg(journal: string): void {
  const [first = '', ...rest] = readFileSync(journal, 'utf8').split('\n');
  const head = JSON.parse(first) as { run: { resume: { sourceSalesforceOrgId?: string } } };
  delete head.run.resume.sourceSalesforceOrgId;
  writeFileSync(journal, [JSON.stringify(head), ...rest].join('\n'));
}

describe('a clone taken up from another alias of its source', () => {
  it('goes on where it stopped, each record written once', async () => {
    const first = await run('SRC', [], 'Contact');
    expect(first.code).toBe(130);

    const taken = await run('src-of-a-colleague', ['--resume', journalOfTheRun()]);

    expect(taken.said).not.toContain('refused');
    expect(taken.code).toBeUndefined();
    expect(taken.sent['Account'] ?? []).toEqual([]);
    expect(first.sent['Account']).toEqual(['Energy one', 'Energy two']);
  });

  it('is taken up again from the first alias once stopped under the second', async () => {
    expect((await run('SRC', [], 'Account')).code).toBe(130);
    const journal = journalOfTheRun();
    expect((await run('src-of-a-colleague', ['--resume', journal], 'Contact')).code).toBe(130);

    const taken = await run('SRC', ['--resume', journal]);

    expect(taken.code).toBeUndefined();
    expect(taken.sent['Account'] ?? []).toEqual([]);
  });

  it('is refused all the same for a flag it did not run with, the source not named among what differs', async () => {
    expect((await run('SRC', [], 'Contact')).code).toBe(130);

    const taken = await run('src-of-a-colleague', [
      ...['--resume', journalOfTheRun()],
      ...['--exclude-object', 'Opportunity'],
    ]);

    expect(taken.code).toBe(1);
    expect(taken.said).toContain('refused (RESUME_CHANGED)');
    expect(taken.said).toContain('it took Opportunity, which this one leaves');
    expect(taken.said).not.toContain('--source');
    expect(taken.sent).toEqual({});
  });

  it('is refused when its journal does not say which org its source was, the alias it ran with to give again', async () => {
    expect((await run('SRC', [], 'Contact')).code).toBe(130);
    const journal = journalOfTheRun();
    withoutItsOrg(journal);

    const other = await run('src-of-a-colleague', ['--resume', journal]);
    expect(other.code).toBe(1);
    expect(other.said).toContain('refused (RESUME_CHANGED)');
    expect(other.said).toContain('--source differs');

    expect((await run('SRC', ['--resume', journal])).code).toBeUndefined();
  });

  it('is refused under the same alias once it names another org, nothing written', async () => {
    expect((await run('SRC', [], 'Contact')).code).toBe(130);
    const journal = journalOfTheRun();
    organizations['SRC'] = REFRESHED;

    const taken = await run('SRC', ['--resume', journal]);

    expect(taken.code).toBe(1);
    expect(taken.said).toContain('refused (RESUME_CHANGED)');
    expect(taken.said).toContain(`SRC is not the org the run to take up read (${SOURCE_ORG})`);
    expect(taken.said).toContain('--remove');
    expect(taken.sent).toEqual({});
  });
});

describe('the records a dry run chose, written from another alias of its source', () => {
  it('are taken as those of the same org', async () => {
    const plan = join(folder, 'energy.roots.json');
    expect((await run('SRC', ['--dry-run', '--roots-plan', plan])).code).toBeUndefined();

    const written = await run('src-of-a-colleague', ['--roots-plan', plan]);

    expect(written.said).not.toContain('refused');
    expect(written.sent['Account']).toEqual(['Energy one', 'Energy two']);
    expect(written.sent['Contact']).not.toContain(ROWS.contactOfRetail);
  });

  it('are refused under the same alias once it names another org, nothing written', async () => {
    const plan = join(folder, 'energy.roots.json');
    expect((await run('SRC', ['--dry-run', '--roots-plan', plan])).code).toBeUndefined();
    organizations['SRC'] = REFRESHED;

    const written = await run('SRC', ['--roots-plan', plan]);

    expect(written.code).toBe(2);
    expect(written.said).toContain('refused (ROOTS_PLAN_MISMATCH)');
    expect(written.said).toContain('were read of another org than this run reads');
    expect(written.sent).toEqual({});
  });
});
