import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { loadOrg, makeConn } from './sfSession.js';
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
import type { SampleSourceOrg } from '../src/test/sampleSourceOrg.js';

/*
 * A clone taken up on the command line once records of its source were
 * deleted: the record it starts from, and rows it was still to write. Live,
 * the clone of an account stopped after its contact, the account deleted in
 * the source, ended "success", exit 0, with nothing copied and not a word of
 * the account nor of the eleven records due.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const DEAL = sourceId('006', 1);
const OTHER_CONTACT = ROWS.otherContactOfEnergyOne;

let stdout: string[];
let said: string[];
let journalDir: string;

beforeEach(() => {
  vi.clearAllMocks();
  stdout = [];
  said = [];
  journalDir = mkdtempSync(join(tmpdir(), 'sandforge-clone-gone-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', journalDir);
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(typeof code === 'number' ? code : undefined);
  });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    said.push(String(chunk));
    return true;
  });
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    said.push(`${String(line)}\n`);
  });
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    said.push(`${String(line)}\n`);
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(journalDir, { recursive: true, force: true });
});

/** Run the command from SRC to TGT, and give the code it stopped on. */
async function clone(...flags: string[]): Promise<number | undefined> {
  stdout = [];
  said = [];
  try {
    await main([
      'node',
      'sandforge-clone.ts',
      '--source',
      'SRC',
      '--target',
      'TGT',
      '--skip-preflight',
      ...flags,
    ]);
    return undefined;
  } catch (err: unknown) {
    if (err instanceof ExitCalled) return err.code;
    throw err;
  }
}

/** Both orgs, the source as given; the clone is cancelled as it writes its contacts. */
function orgs(source: SampleSourceOrg = rootsSource()) {
  let stopped = false;
  const target = targetConn((call: TargetCreate) => {
    if (call.name !== 'Contact' || stopped) return;
    stopped = true;
    process.emit('SIGINT', 'SIGINT');
  });
  const conns = { SRC: sourceConn(source), TGT: target.conn };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: '',
    instanceUrl: `https://${alias.toLowerCase()}.example.com`,
    accessToken: 'token',
  }));
  vi.mocked(makeConn).mockImplementation((org) => conns[org.alias as keyof typeof conns]);
  return { source, target };
}

/** The journal of the one clone that ran. */
function journal(): string {
  const dir = join(journalDir, 'forge-runs');
  const [name] = readdirSync(dir).filter((file) => file.endsWith('.ndjson'));
  if (name === undefined) throw new Error('the run kept no journal');
  return join(dir, name);
}

/** Delete `ids` of `object` in the source, and give what puts them back. */
function gone(source: SampleSourceOrg, object: string, ...ids: string[]): () => void {
  const rows = source.rows.get(object) ?? [];
  source.rows.set(
    object,
    rows.filter((row) => !ids.includes(String(row['Id']))),
  );
  return () => source.rows.set(object, rows);
}

/** What the JSON of a clone says of the records gone. */
interface GoneJson {
  result: {
    status: string;
    errors: Array<{
      objectApiName: string;
      failedCount: number;
      goneFromSource?: { rows: number; ids: string[]; startedFrom?: string[] };
    }>;
    roots?: { gone: string[]; written: number; failed: unknown[] };
  };
}

/** Per object, what `--json` says is gone from the source. */
function goneInJson(): Record<string, unknown> {
  const { result } = JSON.parse(stdout.join('')) as GoneJson;
  return Object.fromEntries(
    result.errors.flatMap(({ objectApiName, goneFromSource }) =>
      goneFromSource ? [[objectApiName, goneFromSource]] : [],
    ),
  );
}

describe('a clone taken up once records of its source were deleted', () => {
  const ONE = ['--record', ROWS.energyOne] as const;

  it('says the record it starts from is gone, with what was deleted under it, and ends on 3', async () => {
    const { source, target } = orgs();
    expect(await clone(...ONE)).toBe(130);
    const before = target.creates.length;
    gone(source, 'Account', ROWS.energyOne);
    gone(source, 'Contact', ROWS.contactOfEnergyOne, OTHER_CONTACT);
    gone(source, 'Opportunity', DEAL);

    expect(await clone(...ONE, '--resume', journal(), '--json')).toBe(3);

    expect(sentNames(target.creates.slice(before))).toEqual({});
    // Its contacts went in before it stopped: they are not among what is lost.
    expect(goneInJson()).toEqual({
      Account: { rows: 0, ids: [], startedFrom: [ROWS.energyOne] },
      Opportunity: { rows: 1, ids: [DEAL] },
    });
    expect((JSON.parse(stdout.join('')) as GoneJson).result.status).toBe('partial');
  });

  it('says so on the screen, names them, and says how they are copied all the same', async () => {
    const { source } = orgs();
    expect(await clone(...ONE)).toBe(130);
    gone(source, 'Account', ROWS.energyOne);
    gone(source, 'Contact', ROWS.contactOfEnergyOne, OTHER_CONTACT);
    gone(source, 'Opportunity', DEAL);

    expect(await clone(...ONE, '--resume', journal())).toBe(3);

    const screen = said.join('');
    expect(screen).toContain('status:  partial');
    expect(screen).toContain(
      'gone from the source org since the run it takes up, not copied (2 object(s)):',
    );
    expect(screen).toContain(`  Account  the clone starts from ${ROWS.energyOne}`);
    expect(screen).toContain(`  Opportunity  1 record(s): ${DEAL}`);
    expect(screen).toContain('recycle bin');
  });

  it('writes what is left under the record gone, and ends on 3 all the same', async () => {
    const { source, target } = orgs();
    expect(await clone(...ONE)).toBe(130);
    const before = target.creates.length;
    gone(source, 'Account', ROWS.energyOne);

    expect(await clone(...ONE, '--resume', journal(), '--json')).toBe(3);

    expect(sentNames(target.creates.slice(before))).toEqual({ Opportunity: ['Deal 1'] });
    expect(goneInJson()).toEqual({
      Account: { rows: 0, ids: [], startedFrom: [ROWS.energyOne] },
    });
  });

  it('names a row due that is gone when the record it starts from is still there', async () => {
    const { source } = orgs();
    expect(await clone(...ONE)).toBe(130);
    gone(source, 'Opportunity', DEAL);

    expect(await clone(...ONE, '--resume', journal(), '--json')).toBe(3);

    expect(goneInJson()).toEqual({ Opportunity: { rows: 1, ids: [DEAL] } });
  });

  it('knows the rows due of a clone killed before it could say what it had read', async () => {
    const { source } = orgs();
    expect(await clone(...ONE)).toBe(130);
    // What a kill leaves of it: nothing past the call of its contacts.
    const file = journal();
    const lines = readFileSync(file, 'utf8').split('\n');
    const last = lines.findIndex((line) => line.startsWith('["c"') && line.includes('"Contact"'));
    writeFileSync(file, `${lines.slice(0, last + 3).join('\n')}\n`);
    rmSync(file.replace(/\.ndjson$/, '.end.json'), { force: true });
    gone(source, 'Opportunity', DEAL);

    expect(await clone(...ONE, '--resume', file, '--json')).toBe(3);

    expect(goneInJson()).toEqual({ Opportunity: { rows: 1, ids: [DEAL] } });
  });

  it('copies them once they are back, by the same line, and ends on 0', async () => {
    const { source, target } = orgs();
    expect(await clone(...ONE)).toBe(130);
    const back = gone(source, 'Opportunity', DEAL);
    expect(await clone(...ONE, '--resume', journal())).toBe(3);
    const before = target.creates.length;
    back();

    expect(await clone(...ONE, '--resume', journal())).toBeUndefined();

    expect(sentNames(target.creates.slice(before))).toEqual({ Opportunity: ['Deal 1'] });
  });

  it('says a row due that is there still, no longer under the record, and ends on 0', async () => {
    const { source, target } = orgs();
    expect(await clone(...ONE)).toBe(130);
    const before = target.creates.length;
    const deals = source.rows.get('Opportunity') ?? [];
    source.rows.set(
      'Opportunity',
      deals.map((row) => (row['Id'] === DEAL ? { ...row, AccountId: ROWS.retail } : row)),
    );

    expect(await clone(...ONE, '--resume', journal())).toBeUndefined();

    expect(sentNames(target.creates.slice(before))).toEqual({});
    expect(said.join('')).toContain(
      '1 Opportunity record this run was still to write is in the source org, and no longer ' +
        `among those it reads: it is not copied (${DEAL}).`,
    );
  });

  it('tells apart, of several records named, the one gone since', async () => {
    const two = [...ONE, '--record', ROWS.energyTwo];
    const { source } = orgs();
    expect(await clone(...two)).toBe(130);
    gone(source, 'Account', ROWS.energyTwo);
    gone(source, 'Contact', ROWS.contactOfEnergyTwo);
    gone(source, 'Opportunity', sourceId('006', 2));

    expect(await clone(...two, '--resume', journal(), '--json')).toBe(3);

    expect(goneInJson()).toEqual({
      Account: { rows: 0, ids: [], startedFrom: [ROWS.energyTwo] },
      Opportunity: { rows: 1, ids: [sourceId('006', 2)] },
    });
  });

  it('says nothing of a clone taken up whose records are all there', async () => {
    orgs();
    expect(await clone(...ONE)).toBe(130);

    expect(await clone(...ONE, '--resume', journal(), '--json')).toBeUndefined();

    expect(goneInJson()).toEqual({});
  });
});
