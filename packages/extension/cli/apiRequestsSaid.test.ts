import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Transport } from 'jsforce/lib/transport';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The two orgs of a clone and of a sync, by the aliases a test loads them with. */
const ORGS = vi.hoisted(() => ({
  SRC: { instanceUrl: 'https://source.my.salesforce.com', orgId: '00D000000000009AAA' },
}));
const sf = vi.hoisted(() => ({ ran: [] as string[], module: {} as Record<string, unknown> }));
vi.mock('child_process', async () => {
  const { fakeSf } = await import('../src/test/wiredOrg.js');
  Object.assign(sf, fakeSf(ORGS));
  return sf.module;
});

import { SlicedOrg, type SlicedRow } from '../src/test/slicedOrg.js';
import { answerTogether, WiredOrg } from '../src/test/wiredOrg.js';
import { main as checkpoint } from './sandforge-checkpoint.js';
import { main as clone } from './sandforge-clone.js';
import { main as empty } from './sandforge-empty.js';
import { main as seed } from './sandforge-seed.js';
import { main as sync } from './sandforge-sync.js';

/*
 * What each command says it sent an org, against what the org counted, over
 * the wire: from the `sf` that loads it to its last read, whichever
 * connection carried it.
 */

const idOf = (prefix: string, n: number, of = 'AAA'): string =>
  `${prefix}${String(n).padStart(12, '0')}${of}`;

function contactsOf(count: number, of = 'AAA'): SlicedRow[] {
  return Array.from({ length: count }, (_, i) => ({
    Id: idOf('003', i + 1, of),
    FirstName: `First${i + 1}`,
    LastName: `Last${i + 1}`,
    Email: `person${i + 1}@example.com`,
    CreatedDate: '2020-01-01T00:00:00.000Z',
    CreatedById: idOf('005', 1),
    LastModifiedDate: '2020-01-01T00:00:00.000Z',
    LastModifiedById: idOf('005', 1),
    SystemModstamp: '2020-01-01T00:00:00.000Z',
    IsDeleted: false,
  }));
}

/** What a rewind or an undo says of its requests with `--json`. */
interface SaidOfAnAct {
  used: number;
  byPhase: Record<string, number>;
  estimated?: number;
}
const totalOf = (byPhase: Record<string, number>): number =>
  Object.values(byPhase).reduce((sum, of) => sum + of, 0);
const wordsOf = (byPhase: Record<string, number>): string =>
  Object.entries(byPhase)
    .map(([phase, sent]) => `${phase} ${sent}`)
    .join(', ');

/** A user who sees and changes every record, as a checkpoint asks one. */
const SEES_ALL = {
  UserPermissionAccess: [
    {
      PermissionsViewAllData: true,
      PermissionsModifyAllData: true,
      PermissionsQueryAllFiles: true,
      PermissionsViewEncryptedData: true,
    },
  ],
};

describe('the API requests a command says it sent', () => {
  let dir: string;
  let stdout: string;
  let stderr: string;
  const journal = process.env.SANDFORGE_JOURNAL_DIR;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sandforge-requests-said-'));
    process.env.SANDFORGE_JOURNAL_DIR = join(dir, 'journal');
    process.exitCode = undefined;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.setTimerTickMode('nextTimerAsync');
    const heard = (hear: (text: string) => void) => (chunk: string | Uint8Array) => {
      hear(String(chunk));
      return true;
    };
    vi.spyOn(process.stdout, 'write').mockImplementation(heard((text) => (stdout += text)));
    vi.spyOn(process.stderr, 'write').mockImplementation(heard((text) => (stderr += text)));
    vi.spyOn(console, 'log').mockImplementation((line: string) => (stdout += `${line}\n`));
    vi.spyOn(console, 'error').mockImplementation((line: string) => (stderr += `${line}\n`));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    process.exitCode = undefined;
    if (journal === undefined) delete process.env.SANDFORGE_JOURNAL_DIR;
    else process.env.SANDFORGE_JOURNAL_DIR = journal;
    rmSync(dir, { recursive: true, force: true });
  });

  /** What a command says in `--json`, and what each org counted of it. */
  async function run(
    orgs: Readonly<Record<string, WiredOrg>>,
    main: (argv: string[]) => Promise<void>,
    ...words: string[]
  ) {
    stdout = '';
    stderr = '';
    answerTogether(Transport, Object.values(orgs));
    const from = new Map(Object.entries(orgs).map(([alias, org]) => [alias, org.received.length]));
    const loaded = sf.ran.length;
    await main(['node', 'the-command.ts', ...words]);
    return {
      said: (stdout === '' ? {} : JSON.parse(stdout)) as { apiRequests?: unknown },
      counted: (alias: string): number =>
        orgs[alias]!.counted(from.get(alias)) +
        sf.ran.slice(loaded).filter((command) => command.includes(alias)).length,
    };
  }

  const orgOf = (count: number): WiredOrg & { held: SlicedOrg } => {
    const held = new SlicedOrg(contactsOf(count));
    return Object.assign(new WiredOrg([held], { rowsOf: SEES_ALL }), { held });
  };
  const sourceOf = (count: number): WiredOrg =>
    new WiredOrg([new SlicedOrg(contactsOf(count, 'SRC'))], { address: ORGS.SRC });

  it('of a clone is what each org counted', async () => {
    const { said, counted } = await run(
      { SRC: sourceOf(450), ORG: orgOf(10) },
      clone,
      ...['--source', 'SRC', '--target', 'ORG', '--record', idOf('003', 1, 'SRC')],
      ...['--depth', 'direct', '--dry-run', '--json'],
    );

    expect(said.apiRequests).toMatchObject({
      source: { sent: counted('SRC') },
      target: { sent: counted('ORG') },
    });
  });

  it('of a sync is what its target counted', async () => {
    const { said, counted } = await run(
      { SRC: sourceOf(450), ORG: orgOf(100) },
      sync,
      ...['--source', 'SRC', '--target', 'ORG', '--object', 'Contact:Email'],
      ...['--dry-run', '--json'],
    );

    expect(said.apiRequests).toMatchObject({ sent: counted('ORG') });
  });

  it('of a seed is what its org counted', async () => {
    const { said, counted } = await run(
      { ORG: orgOf(10) },
      seed,
      ...['--target', 'ORG', '--object', 'Contact:5', '--dry-run', '--json'],
    );

    expect(said.apiRequests).toMatchObject({ sent: counted('ORG') });
  });

  it('of an emptying is what its org counted', async () => {
    // Its panel's own patience is a timer: passed over, no answer came in time.
    vi.useRealTimers();
    const { said, counted } = await run(
      { ORG: orgOf(450) },
      empty,
      ...['--target', 'ORG', '--objects', 'Contact', '--dry-run', '--json'],
    );

    expect(said.apiRequests).toMatchObject({ sent: counted('ORG') });
  });

  it('of a checkpoint, of a rewind to it and of its undo is what their org counted, each part named', async () => {
    vi.useRealTimers();
    const orgs = { ORG: orgOf(450) };
    const store = ['--store', join(dir, 'checkpoints'), '--json'];

    const taken = await run(
      orgs,
      checkpoint,
      ...['take', '--org', 'ORG', '--object', 'Contact', '--name', 'before', ...store],
    );
    const takenCounted = taken.counted('ORG');
    const takeSaid = stderr;
    const { requests } = taken.said as {
      requests?: { total: number; byPhase: Record<string, number> };
    };
    const later = new Date(Date.now() + 1000).toISOString();
    for (const row of orgs.ORG.held.rows.slice(0, 3)) {
      Object.assign(row, { LastName: 'Someone', SystemModstamp: later, LastModifiedDate: later });
    }
    const rewound = await run(
      orgs,
      checkpoint,
      ...['rewind', '--org', 'ORG', '--checkpoint', 'before', '--yes', ...store],
    );

    expect(requests?.total).toBe(takenCounted);
    expect(totalOf(requests?.byPhase ?? {})).toBe(takenCounted);
    expect(takeSaid).toContain(`sent ${takenCounted} API requests to the org`);
    expect(rewound.said.apiRequests).toMatchObject({ used: rewound.counted('ORG') });
    // What its preview said, about, is of the rewind alone: the rest is named beside it.
    const { byPhase, estimated } = rewound.said.apiRequests as SaidOfAnAct;
    expect(Object.keys(byPhase)).toEqual(['connection', 'preview', 'checks', 'writes']);
    expect(totalOf(byPhase)).toBe(rewound.counted('ORG'));
    expect(estimated).toBe(Number(/ · about (\d+) API requests of the /.exec(stderr)?.[1]));
    expect(stderr).toContain(
      `  sent ${rewound.counted('ORG')} API requests to the org: ${wordsOf(byPhase)} ` +
        `(about ${estimated} estimated for the last two); `,
    );

    const undone = await run(
      orgs,
      checkpoint,
      ...['undo', '--org', 'ORG', '--checkpoint', 'before', '--yes', ...store],
    );
    const ofUndo = undone.said.apiRequests as SaidOfAnAct;
    expect(ofUndo).toMatchObject({ used: undone.counted('ORG') });
    expect(Object.keys(ofUndo.byPhase)).toEqual(['connection', 'checks', 'writes']);
    expect(totalOf(ofUndo.byPhase)).toBe(undone.counted('ORG'));
    expect(stderr).toContain(
      `  sent ${undone.counted('ORG')} API requests to the org: ${wordsOf(ofUndo.byPhase)}; `,
    );
  });
});
