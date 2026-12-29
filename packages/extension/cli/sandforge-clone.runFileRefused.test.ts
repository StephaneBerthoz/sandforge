/**
 * A clone whose journal the disk refuses says so under its code
 * (`RUN_FILE_UNWRITTEN`), as Seed and Sync do: refused, exit 1, when no call
 * had gone; partial otherwise, what it wrote named in a summary its removal
 * reads. The journal is written between two calls, by nobody who could catch
 * it: the refusal ended the process, exit 1, `--json` said a line of its
 * progress under `refused`, and `--remove` read no run in it while the
 * records of the run were in the org.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The bytes the disk still takes of a journal; every one of them unless a test says otherwise. */
const disk = vi.hoisted(() => ({ room: Number.POSITIVE_INFINITY }));

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return {
    ...fs,
    // A disk that fills up takes the start of a write, and refuses the next.
    writeSync: (fd: number, bytes: Buffer, from: number): number => {
      const takes = Math.min(disk.room, bytes.length - from);
      if (takes <= 0) {
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), {
          code: 'ENOSPC',
        });
      }
      disk.room -= takes;
      return fs.writeSync(fd, bytes, from, takes);
    },
  };
});
vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { DONE_EXIT, FAILED_EXIT } from './exitCodes.js';
import { typedWord } from './invocation.js';
import { main } from './sandforge-clone';
import { runInProcess } from './testing/envWorld.js';
import { playRefusal, recordWrites, type ArrangedOrgs } from './testing/refusalContract.js';
import {
  rootsSource,
  sentNames,
  sourceConn,
  targetConn,
  type TargetCreate,
} from './testing/cloneRootsWorld.js';

const ENERGY = "SELECT Id FROM Account WHERE Industry = 'Energy'";

/** A clone of the two accounts in Energy, their contacts and opportunities, with `extra`. */
const lineOf = (...extra: string[]): string[] => [
  '--query',
  ENERGY,
  '--source',
  'SRC',
  '--target',
  'TGT',
  '--skip-preflight',
  ...extra,
];

/** Both orgs answering for SRC and TGT; `onCreate` hears each call to the target. */
function orgs(onCreate?: (call: TargetCreate) => void) {
  const writes: string[] = [];
  const target = targetConn(onCreate);
  const conns = {
    SRC: recordWrites(sourceConn(rootsSource()), writes),
    TGT: recordWrites(target.conn, writes),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: '',
    instanceUrl: `https://${alias.toLowerCase()}.example.com`,
    accessToken: 'token',
  }));
  vi.mocked(makeConn).mockImplementation((org) => conns[org.alias as keyof typeof conns]);
  return { creates: target.creates, writes } satisfies ArrangedOrgs & { creates: TargetCreate[] };
}

const clone = (...line: string[]) =>
  runInProcess(() => main(['node', 'sandforge-clone.ts', ...line]));

let dir: string;

beforeEach(() => {
  disk.room = Number.POSITIVE_INFINITY;
  dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-disk-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
  // No sf on the PATH: a test that reached it would fail, never run it.
  vi.stubEnv('PATH', dir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const RUNS = (): string => join(dir, 'forge-runs');
/** The journal the run kept, the only one of the folder. */
const journalOf = (): string => {
  const kept = readdirSync(RUNS()).filter((file) => file.endsWith('.ndjson'));
  expect(kept).toHaveLength(1);
  return join(RUNS(), kept[0]!);
};

interface Said {
  refused?: { code: string; message: string };
  interrupted?: boolean;
  journal?: string;
  result: {
    status: string;
    successCount: number;
    remapTable: Record<string, string>;
    stopped?: { code: string; message: string };
  };
}

describe('sandforge-clone, a run whose journal the disk refuses', () => {
  it.each<[string, () => void]>([
    ['its folder cannot be made', () => writeFileSync(RUNS(), 'not a folder')],
    ['it takes no line past the first', () => void (disk.room = 0)],
  ])(
    'is refused before its first write, played the four ways a pipeline meets it: %s',
    async (_why, refuse) => {
      const breaches = await playRefusal(
        {
          tool: 'sandforge-clone',
          run: main,
          arrange: () => {
            rmSync(RUNS(), { recursive: true, force: true });
            refuse();
            return orgs();
          },
        },
        {
          name: 'a journal the disk will not take',
          code: 'RUN_FILE_UNWRITTEN',
          line: lineOf(),
          exit: FAILED_EXIT,
          // A dry run writes no journal: it goes.
          dryRun: { as: 'goes', exit: DONE_EXIT },
          coded: true,
        },
      );

      expect(breaches).toEqual([]);
    },
  );

  it('leaves no journal, and no lock, of a run that never began', async () => {
    orgs();
    disk.room = 0;

    const ran = await clone(...lineOf());

    expect(ran.code).toBe(FAILED_EXIT);
    expect(ran.stderr).toContain('Nothing was written');
    expect(readdirSync(RUNS())).toEqual([]);
  });

  it('stops before the call whose line the disk refused once it wrote: partial, what it wrote in its summary, its code on its line', async () => {
    const { creates } = orgs(({ name }) => {
      // Full once the contacts went: what they are in the target has no line.
      if (name === 'Contact') disk.room = 10;
    });

    const ran = await clone(...lineOf('--json'));

    expect(Object.keys(sentNames(creates))).toEqual(['Account', 'Contact']);
    expect(ran.code).toBe(DONE_EXIT);
    const answer = JSON.parse(ran.stdout) as Said;
    expect(answer.refused).toBeUndefined();
    // Nobody stopped it.
    expect(answer.interrupted).toBeUndefined();
    expect(answer.result).toMatchObject({
      status: 'partial',
      successCount: 5,
      stopped: { code: 'RUN_FILE_UNWRITTEN' },
    });
    expect(Object.keys(answer.result.remapTable)).toHaveLength(5);
    expect(ran.stderr).toContain(
      "refused (RUN_FILE_UNWRITTEN): The run's journal could not take a line (ENOSPC: no space " +
        'left on device, write): the run stopped there, and sent no call after it.',
    );
    const journal = journalOf();
    expect(ran.stderr).toContain('What it wrote is in TGT. Free some space on that disk');
    expect(ran.stderr).toContain(`--remove ${typedWord(journal)} --target TGT takes it back`);
    expect(ran.stderr).toContain(
      `--resume ${typedWord(journal)} writes what is left, and nothing twice`,
    );
  });

  it('exits on 3 under --fail-on-partial, and says the same without --json', async () => {
    orgs(({ name }) => {
      if (name === 'Contact') disk.room = 0;
    });

    const ran = await clone(...lineOf('--fail-on-partial'));

    expect(ran.code).toBe(3);
    expect(ran.stdout).toContain('status:  partial');
    expect(ran.stdout + ran.stderr).toContain('refused (RUN_FILE_UNWRITTEN)');
  });

  it('is taken back by the summary it printed, once the disk has room', async () => {
    orgs(({ name }) => {
      if (name === 'Contact') disk.room = 10;
    });
    const ran = await clone(...lineOf('--json'));
    const summary = join(dir, 'clone.json');
    writeFileSync(summary, ran.stdout);
    disk.room = Number.POSITIVE_INFINITY;

    const removed = await clone('--remove', summary, '--target', 'TGT', '--preview', '--json');

    expect(removed.stderr).not.toContain('refused');
    expect(removed.code).toBe(DONE_EXIT);
  });

  it('is taken up once the disk has room, and writes only what is left', async () => {
    // Room for the lines of the accounts it created, and the start of the next call's.
    const first = orgs(({ rows }) => {
      if (rows.some(({ Name }) => Name === 'Energy two')) disk.room = 150;
    });
    const cut = await clone(...lineOf('--json'));
    expect(JSON.parse(cut.stdout)).toMatchObject({
      result: { status: 'partial', stopped: { code: 'RUN_FILE_UNWRITTEN' } },
    });
    const journal = journalOf();
    disk.room = Number.POSITIVE_INFINITY;
    const { creates } = orgs();

    const ran = await clone(...lineOf('--resume', journal, '--json'));

    expect(ran.stderr).not.toContain('refused');
    expect(Object.keys(sentNames(first.creates))).toEqual(['Account']);
    expect(sentNames(creates)['Account']).toBeUndefined();
    expect([...(sentNames(creates)['Contact'] ?? [])].sort()).toEqual(['One', 'One bis', 'Two']);
    // What the cut part left at its end is not read as part of the next one's first line.
    for (const line of readFileSync(journal, 'utf8').split('\n').slice(-3, -1)) {
      expect(() => JSON.parse(line) as unknown).not.toThrow();
    }
  });

  it('refuses the resume while the disk still takes nothing, the journal kept as it was', async () => {
    orgs(({ name }) => {
      if (name === 'Contact') disk.room = 10;
    });
    await clone(...lineOf('--json'));
    const journal = journalOf();
    const before = readFileSync(journal, 'utf8');
    disk.room = 0;
    const { creates } = orgs();

    const ran = await clone(...lineOf('--resume', journal, '--json'));

    expect(ran.code).toBe(FAILED_EXIT);
    expect(JSON.parse(ran.stdout)).toMatchObject({ refused: { code: 'RUN_FILE_UNWRITTEN' } });
    expect(creates).toEqual([]);
    expect(readFileSync(journal, 'utf8')).toBe(before);

    const removal = await clone('--remove', journal, '--target', 'TGT', '--json');
    expect(removal.code).toBe(FAILED_EXIT);
    expect(JSON.parse(removal.stdout)).toMatchObject({ refused: { code: 'RUN_FILE_UNWRITTEN' } });
    expect(removal.stderr).toContain('Nothing was deleted');
    expect(existsSync(journal)).toBe(true);
  });
});
