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
// A removal is the real one; the org it deletes from, one in memory where a test gives it.
vi.mock('../src/modules/forge/ForgeRunRemoval.js', async (original) => {
  const actual = await original<typeof import('../src/modules/forge/ForgeRunRemoval.js')>();
  return { ...actual, removalOrg: vi.fn(actual.removalOrg) };
});

import type { Connection } from 'jsforce';
import { callsInFlight } from '../src/modules/forge/ForgeInFlight.js';
import { removalOrg, type RemovalOrg } from '../src/modules/forge/ForgeRunRemoval.js';
import { nodeRunFile } from '../src/modules/forge/ForgeRunStore.js';
import { MEMORY_ORG_USER, MemoryRemovalOrg } from '../src/test/memoryRemovalOrg.js';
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

/**
 * The same orgs, the target keeping the records it creates — their industry
 * changed as it saves them, as a flow of its own does before the save — and
 * answering the reads and the deletes of a removal. `onCreate` hears each call
 * once the target committed it.
 */
function orgsKeepingRecords(onCreate?: (call: TargetCreate) => void) {
  const held = new MemoryRemovalOrg({
    Account: [
      { childSObject: 'Contact', field: 'AccountId', cascadeDelete: true },
      { childSObject: 'Opportunity', field: 'AccountId', cascadeDelete: true },
    ],
  });
  const arranged = orgs();
  const conn = vi.mocked(makeConn).getMockImplementation()!({ alias: 'TGT' } as never);
  const { sobject, query } = conn as unknown as {
    sobject: (name: string) => { create: (rows: TargetCreate['rows']) => Promise<unknown> };
    query: (soql: string, options?: { scanAll?: boolean }) => Promise<unknown>;
  };
  Object.assign(conn, {
    sobject: (name: string) => {
      const object = sobject(name);
      return {
        ...object,
        create: async (rows: TargetCreate['rows']) => {
          const answers = (await object.create(rows)) as Array<{ id: string }>;
          answers.forEach(({ id }, i) =>
            held.add(name, {
              ...rows[i],
              Id: id,
              ...(name === 'Account' ? { Industry: 'Utilities' } : {}),
              CreatedById: MEMORY_ORG_USER,
              LastModifiedById: MEMORY_ORG_USER,
            }),
          );
          onCreate?.({ name, rows });
          return answers;
        },
      };
    },
    identity: async () => ({ user_id: MEMORY_ORG_USER }),
    query: (soql: string, options?: { scanAll?: boolean }) =>
      / FROM (?:Account|Contact|Opportunity)\b/.test(soql)
        ? held.query(soql, options)
        : query(soql, options),
  } satisfies Partial<Record<keyof Connection, unknown>>);
  vi.mocked(removalOrg).mockReturnValue(held as unknown as RemovalOrg);
  return { ...arranged, held };
}

/** The ids `held` holds of what the clone writes. */
const inTheTarget = (held: MemoryRemovalOrg): string[] =>
  ['Account', 'Contact', 'Opportunity'].flatMap((name) => held.all(name).map(({ Id }) => Id));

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
    expect(ran.stderr).toContain(
      'What it wrote is in TGT. The journal does not name 3 Contact it created; the summary does. ' +
        'Free some space on that disk',
    );
    expect(ran.stderr).toContain('--remove <file> --target TGT takes all of it back');
    expect(ran.stderr).toContain('--resume <file> writes what is left, and nothing twice.');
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

  it.each(['Account', 'Contact'])(
    'is taken back whole by the summary it printed, its journal cut before the answer of the %s call',
    async (last) => {
      const { held } = orgsKeepingRecords(({ name }) => {
        if (name === last) disk.room = 10;
      });
      const ran = await clone(...lineOf('--json'));
      const summary = join(dir, 'clone.json');
      writeFileSync(summary, ran.stdout);
      const named = Object.values((JSON.parse(ran.stdout) as Said).result.remapTable);
      expect(named.sort()).toEqual(inTheTarget(held).sort());
      expect(named).not.toEqual([]);
      disk.room = Number.POSITIVE_INFINITY;

      const preview = await clone('--remove', summary, '--target', 'TGT', '--preview', '--json');
      const removed = await clone('--remove', summary, '--target', 'TGT', '--json');

      expect(JSON.parse(preview.stdout)).toMatchObject({ preview: { planned: named.length } });
      expect(removed.stderr).not.toContain('they stay');
      expect(inTheTarget(held)).toEqual([]);
      expect(JSON.parse(removed.stdout)).toMatchObject({
        result: { status: 'success', planned: named.length },
      });
      expect(JSON.parse(removed.stdout).result.mayHaveBeenWritten).toBeUndefined();
      expect(removed.code).toBe(DONE_EXIT);
      // Its journal names them from here on: nothing of the run is left unknown.
      expect(callsInFlight(nodeRunFile(journalOf(), { readOnly: true }))).toBe(0);
    },
  );

  it.each(['--summary', '--json'])(
    'is taken up by its summary, which names what its journal does not, the target having changed it: %s',
    async (how) => {
      const { creates, held } = orgsKeepingRecords(({ name }) => {
        if (name === 'Account') disk.room = 10;
      });
      const summary = join(dir, 'clone.json');
      const cut = await clone(...lineOf(...(how === '--json' ? [how] : [how, summary])));
      if (how === '--json') writeFileSync(summary, cut.stdout);
      const said = cut.stdout + cut.stderr;
      expect(said).toContain('does not name 2 Account it created; the summary does.');
      expect(said).toContain(
        how === '--json'
          ? '--resume <file> writes what is left'
          : `--resume ${typedWord(summary)}, and another --summary file, writes what is left`,
      );
      disk.room = Number.POSITIVE_INFINITY;

      const ran = await clone(
        ...lineOf('--resume', summary, '--summary', join(dir, 'taken-up.json')),
      );

      expect(ran.stdout + ran.stderr).not.toContain('refused');
      expect(ran.code).toBe(DONE_EXIT);
      expect(sentNames(creates)['Account']).toHaveLength(2);
      expect(held.all('Contact')).toHaveLength(3);
    },
  );

  it('names them itself when no summary does, and is not taken up while it cannot tell them, as it said', async () => {
    const { creates, held } = orgsKeepingRecords(({ name }) => {
      if (name === 'Account') disk.room = 10;
    });
    const cut = await clone(...lineOf());
    const journal = journalOf();
    const ids = inTheTarget(held);
    expect(ids).toHaveLength(2);
    expect(cut.stdout).toContain(`does not name 2 Account it created: ${ids.join(', ')}.`);
    expect(cut.stdout).toContain(
      `--resume ${typedWord(journal)} looks for those in TGT first, by the values they were sent ` +
        'with, and is refused when it cannot tell them: it writes nothing twice.',
    );
    disk.room = Number.POSITIVE_INFINITY;

    const ran = await clone(...lineOf('--resume', journal, '--json'));

    expect(JSON.parse(ran.stdout)).toMatchObject({ refused: { code: 'RESUME_UNCERTAIN' } });
    expect(sentNames(creates)['Account']).toHaveLength(2);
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
    const { creates } = orgsKeepingRecords(({ name }) => {
      if (name === 'Contact') disk.room = 10;
    });
    await clone(...lineOf('--json'));
    const journal = journalOf();
    const before = readFileSync(journal, 'utf8');
    disk.room = 0;
    const sent = creates.length;

    const ran = await clone(...lineOf('--resume', journal, '--json'));

    expect(ran.code).toBe(FAILED_EXIT);
    expect(JSON.parse(ran.stdout)).toMatchObject({ refused: { code: 'RUN_FILE_UNWRITTEN' } });
    expect(creates).toHaveLength(sent);
    expect(readFileSync(journal, 'utf8')).toBe(before);

    const removal = await clone('--remove', journal, '--target', 'TGT', '--json');
    expect(removal.code).toBe(FAILED_EXIT);
    expect(JSON.parse(removal.stdout)).toMatchObject({ refused: { code: 'RUN_FILE_UNWRITTEN' } });
    expect(removal.stderr).toContain('Nothing was deleted');
    expect(existsSync(journal)).toBe(true);
  });
});
