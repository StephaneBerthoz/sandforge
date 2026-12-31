import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { loadOrg, makeConn } from './sfSession.js';
import { typedWord } from './invocation.js';
import { main } from './sandforge-clone';
import {
  ROWS,
  rootsSource,
  sentNames,
  sourceConn,
  sourceId,
  targetConn,
  type TargetCreate,
} from './testing/cloneRootsWorld.js';

/*
 * The same clone twice between the same two orgs: the second made a second
 * copy of every record, its dry run answering that a real run would go.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** The target, which counts what it holds of the ids it is asked for: all it created, less those deleted by hand. */
function countingTarget() {
  const { conn, creates } = targetConn((call: TargetCreate) => {
    held.add(call.name);
    onCreate(call);
  });
  const held = new Set<string>();
  const gone = new Set<string>();
  const counted: string[] = [];
  const inner = conn as unknown as { query: (soql: string) => Promise<unknown> };
  const query = inner.query;
  inner.query = async (soql: string) => {
    const count = /^SELECT COUNT\(\) FROM (\w+) WHERE \(?Id IN \((.*?)\)/.exec(soql);
    if (!count) return query(soql);
    counted.push(count[1]!);
    const ids = count[2]!.split(',');
    return {
      totalSize: gone.has(count[1]!) ? 0 : ids.length,
      done: true,
      records: [],
    };
  };
  return { conn, creates, counted, gone };
}

let onCreate: (call: TargetCreate) => void;
let journalDir: string;
let stdout: string;
let stderr: string;
let target: ReturnType<typeof countingTarget>;

beforeEach(() => {
  vi.clearAllMocks();
  onCreate = () => undefined;
  stdout = '';
  stderr = '';
  journalDir = mkdtempSync(join(tmpdir(), 'sandforge-clone-again-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', journalDir);
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(typeof code === 'number' ? code : undefined);
  });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderr += String(chunk);
    return true;
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    stderr += `${String(line)}\n`;
  });
  target = countingTarget();
  vi.mocked(loadOrg).mockImplementation(
    async (alias: string) =>
      ({ alias, username: `${alias.toLowerCase()}@example.com` }) as Awaited<
        ReturnType<typeof loadOrg>
      >,
  );
  const source = sourceConn(rootsSource());
  vi.mocked(makeConn).mockImplementation((org) =>
    (org as { alias: string }).alias === 'TGT' ? target.conn : (source as Connection),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(journalDir, { recursive: true, force: true });
});

/** Run the clone with --json: its exit code, and the summary it printed. */
async function clone(...args: string[]) {
  stdout = '';
  stderr = '';
  let code = 0;
  try {
    await main([
      'node',
      'sandforge-clone.ts',
      ...['--source', 'SRC', '--target', 'TGT', '--json', '--accept-automation'],
      ...args,
    ]);
  } catch (err: unknown) {
    if (!(err instanceof ExitCalled)) throw err;
    code = err.code ?? 0;
  }
  return { code, json: JSON.parse(stdout) as Record<string, unknown>, stderr };
}

const theAccount = ['--record', ROWS.energyOne];

describe('the same clone again between the same two orgs', () => {
  it('is refused before its first write, with when, how many, and both ways out; its dry run says so', async () => {
    expect((await clone(...theAccount)).code).toBe(0);
    const [journal] = readdirSync(join(journalDir, 'forge-runs')).filter((name) =>
      name.endsWith('.ndjson'),
    );
    const sent = target.creates.length;

    const dry = await clone(...theAccount, '--dry-run');
    expect(dry.code).toBe(1);
    expect(dry.json).toMatchObject({
      earlierCopies: {
        asked: true,
        objects: expect.arrayContaining([
          { objectApiName: 'Account', count: 1 },
          { objectApiName: 'Contact', count: 2 },
        ]),
        takeBack: expect.stringContaining(
          `--remove ${typedWord(join(journalDir, 'forge-runs', journal!))} --target TGT --preview`,
        ),
      },
      wouldBeRefusedCodes: ['SECOND_COPY_UNCONFIRMED'],
    });

    const again = await clone(...theAccount);
    expect(again.code).toBe(1);
    expect(again.json).toMatchObject({ refused: { code: 'SECOND_COPY_UNCONFIRMED' } });
    expect(again.stderr).toContain('The last clone from SRC to TGT that wrote these records');
    expect(again.stderr).toContain('--accept-second-copy');
    expect(target.creates).toHaveLength(sent);
  });

  it('goes on with --accept-second-copy, which it says, and once the copies are gone from the target', async () => {
    await clone(...theAccount);

    const accepted = await clone(...theAccount, '--accept-second-copy');
    expect(accepted.code).toBe(0);
    expect(accepted.stderr).toContain('--accept-second-copy accepts it.');
    expect(accepted.json).toMatchObject({ earlierCopies: { asked: true } });

    for (const name of ['Account', 'Contact', 'Opportunity']) target.gone.add(name);
    const gone = await clone(...theAccount);
    expect(gone.code).toBe(0);
    expect(gone.json).not.toHaveProperty('earlierCopies');
  });

  it('asks nothing of another record between them, and says what goes in again with it', async () => {
    await clone('--record', ROWS.contactOfEnergyOne);
    expect(sentNames(target.creates).Account).toHaveLength(1);

    const other = await clone('--record', ROWS.otherContactOfEnergyOne);

    expect(other.code).toBe(0);
    expect(other.json).toMatchObject({
      earlierCopies: {
        asked: false,
        objects: [
          { objectApiName: 'Account', count: 1 },
          { objectApiName: 'Opportunity', count: 1 },
        ],
      },
    });
    expect(other.stderr).toContain("Delete that run's records first");
  });

  it('is asked of a clone another one came after that shares only what comes with it', async () => {
    await clone('--record', ROWS.contactOfEnergyOne);
    await clone('--record', ROWS.otherContactOfEnergyOne);

    const again = await clone('--record', ROWS.contactOfEnergyOne);

    expect(again.code).toBe(1);
    expect(again.json).toMatchObject({
      refused: {
        code: 'SECOND_COPY_UNCONFIRMED',
        message: expect.stringContaining('Contact (1)'),
      },
    });
  });

  it('is asked of a clone stopped once its account was written, then resumed, both parts counted', async () => {
    let stopped = false;
    onCreate = ({ name }) => {
      if (name !== 'Contact' || stopped) return;
      stopped = true;
      process.emit('SIGINT', 'SIGINT');
    };
    expect((await clone(...theAccount)).code).toBe(130);
    const [journal] = readdirSync(join(journalDir, 'forge-runs')).filter((name) =>
      name.endsWith('.ndjson'),
    );
    const path = join(journalDir, 'forge-runs', journal!);
    expect((await clone(...theAccount, '--resume', path)).code).toBe(0);

    const again = await clone(...theAccount);

    expect(again.code).toBe(1);
    expect(again.json).toMatchObject({
      refused: {
        code: 'SECOND_COPY_UNCONFIRMED',
        message: expect.stringContaining('Account (1), Contact (2), Opportunity (1)'),
      },
    });
  });

  it('is asked of whole tables too, whose rows it holds none of, but not under another filter', async () => {
    const table = ['--object', 'Opportunity', '--where'];
    expect((await clone(...table, `Id = '${sourceId('006', 1)}'`)).code).toBe(0);

    expect((await clone(...table, `Id = '${sourceId('006', 2)}'`)).code).toBe(0);
    const same = await clone(...table, `Id = '${sourceId('006', 2)}'`);

    expect(same.code).toBe(1);
    expect(same.json).toMatchObject({ refused: { code: 'SECOND_COPY_UNCONFIRMED' } });
  });
});
