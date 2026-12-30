import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(actual.loadOrg), makeConn: vi.fn(actual.makeConn) };
});
const readAutomation = vi.hoisted(() => vi.fn());
vi.mock('./sandforge-clone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./sandforge-clone.js')>()),
  targetAutomationReader: () => ({ read: readAutomation }),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { commandOf, typedWord } from './invocation.js';
import { main } from './sandforge-autopilot';
import { readRunFile, syncRemovalPlan } from '../src/modules/sync/SyncRunCreations.js';
import { countingConnection, describeOf, largeOrg } from '../src/test/largeOrg';

/*
 * The same line given twice: the second run made a second copy of every
 * record, and neither its dry run nor the run said the first was there.
 */

const argv = (...rest: string[]) => [
  'node',
  'sandforge-autopilot.ts',
  '--source',
  'SRC',
  '--target',
  'TGT',
  '--object',
  'Lead',
  ...rest,
];

/** A source of three leads, and a target that holds what it is sent until `held` drops it. */
function orgs() {
  const org = largeOrg();
  org.rows.Lead = (org.rows.Lead ?? []).slice(0, 3);
  const source = countingConnection(org);
  const target = countingConnection(org);
  const held = new Set<string>();
  const asked: string[] = [];
  let next = 0;
  const create = vi.fn(async (records: unknown[]) =>
    records.map(() => {
      const id = `00Q00000000000${++next}AAA`;
      held.add(id);
      return { id, success: true, errors: [] };
    }),
  );
  const sourceConn = {
    ...source.conn,
    query: async (soql: string) =>
      source.conn.query(
        soql.startsWith('SELECT FIELDS(ALL) FROM Lead')
          ? soql.replace('FIELDS(ALL)', 'Id, LastName, Company')
          : soql,
      ),
  };
  const targetConn = {
    ...target.conn,
    query: async (soql: string) => {
      if (soql.includes('FROM Organization')) {
        return {
          records: [{ Id: '00D000000000001AAA', IsSandbox: true }],
          totalSize: 1,
          done: true,
        };
      }
      if (soql.startsWith('SELECT COUNT() FROM Lead WHERE Id IN')) {
        asked.push(soql);
        const named = [...soql.matchAll(/'(\w{18})'/g)].map((match) => match[1] ?? '');
        return { records: [], totalSize: named.filter((id) => held.has(id)).length, done: true };
      }
      return target.conn.query(soql);
    },
    request: vi.fn(async () => ({
      DataStorageMB: { Max: 200, Remaining: 150 },
      DailyApiRequests: { Max: 15_000, Remaining: 14_000 },
    })),
    sobject: (name: string) => ({ describe: async () => describeOf(org, name), create }),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: `${alias}@example.invalid`,
    accessToken: 'token',
    instanceUrl: 'https://example.invalid',
  }));
  vi.mocked(makeConn).mockImplementation(
    (session) => (session.alias === 'SRC' ? sourceConn : targetConn) as never,
  );
  return { create, held, asked };
}

describe('sandforge-autopilot: a second run between the same orgs', () => {
  let out: string[];
  let err: string[];
  let journals: string | undefined;

  beforeEach(() => {
    journals = process.env['SANDFORGE_JOURNAL_DIR'];
    process.env['SANDFORGE_JOURNAL_DIR'] = mkdtempSync(join(tmpdir(), 'autopilot-twice-'));
    out = [];
    err = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out.push(String(chunk));
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      err.push(String(chunk));
      return true;
    });
    readAutomation.mockReset();
    readAutomation.mockResolvedValue({
      objectsRead: ['Lead'],
      objects: [],
      unread: [],
      conditionsNotRead: 0,
      conditionsBound: 25,
      requests: 4,
    });
  });

  afterEach(() => {
    process.env['SANDFORGE_JOURNAL_DIR'] = journals;
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  const runFiles = () => {
    const folder = join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', 'autopilot-runs');
    return readdirSync(folder).map((name) => join(folder, name));
  };

  it('refuses it before its first write, with what is there, since when, and both ways out', async () => {
    const { create } = orgs();
    await main(argv('--json'));
    expect(create).toHaveBeenCalledTimes(1);
    out = [];

    await expect(main(argv('--json'))).rejects.toThrow('SECOND_COPY_UNCONFIRMED');

    expect(create).toHaveBeenCalledTimes(1);
    const { refused } = JSON.parse(out.join('')) as { refused: { code: string; message: string } };
    expect(refused.code).toBe('SECOND_COPY_UNCONFIRMED');
    const today = new Date().toISOString().slice(0, 10);
    expect(refused.message).toContain(
      `The last Autopilot run from SRC to TGT that wrote these records, started ${today}`,
    );
    expect(refused.message).toContain('created some still in TGT: Lead (3)');
    // The way that leaves no second copy, on the file the first run kept.
    expect(refused.message).toContain(
      `--remove ${typedWord(runFiles()[0]!)} --target TGT --preview`,
    );
    expect(refused.message).toContain('or give --accept-second-copy');
  });

  it('says it on the dry run too, which ends as the run would be refused', async () => {
    orgs();
    await main(argv('--json'));
    out = [];

    await main(argv('--json', '--dry-run'));

    const plan = JSON.parse(out.join('')) as {
      earlierCopies: { objects: unknown; asked: boolean };
      wouldBeRefusedCodes: string[];
    };
    expect(plan.earlierCopies).toMatchObject({
      objects: [{ objectApiName: 'Lead', count: 3 }],
      asked: true,
    });
    expect(plan.wouldBeRefusedCodes).toEqual(['SECOND_COPY_UNCONFIRMED']);
    expect(process.exitCode).toBe(1);
  });

  it('goes on with the flag, and says it', async () => {
    const { create } = orgs();
    await main(argv('--json'));
    err = [];

    await main(argv('--json', '--accept-second-copy'));

    expect(create).toHaveBeenCalledTimes(2);
    expect(err.join('')).toContain('Lead (3). This one inserts them again. --accept-second-copy');
  });

  it('has nothing to say once the first copies are gone from the target', async () => {
    const { create, held } = orgs();
    await main(argv('--json'));
    held.clear();
    err = [];

    await main(argv('--json'));

    expect(create).toHaveBeenCalledTimes(2);
    expect(err.join('')).not.toContain('inserts them again');
  });

  it('says which file, or that the folder, of the runs before could not be read, and goes on', async () => {
    const { create } = orgs();
    await main(argv('--json'));
    const [file] = runFiles();
    writeFileSync(file ?? '', 'not a run\n');
    out = [];
    err = [];

    await main(argv('--json', '--dry-run'));
    const said = (path: string) => `earlier Autopilot runs: ${path} could not be read (`;
    const unknown = 'whether one already copied these records is not known: if one did, they are';
    expect(err.join('')).toContain(said(file ?? ''));
    expect(err.join('')).toContain(unknown);
    expect(JSON.parse(out.join(''))).toMatchObject({
      earlierRunsUnread: { path: file, reason: expect.any(String) },
    });
    err = [];
    await main(argv('--json'));
    expect(create).toHaveBeenCalledTimes(2);
    expect(err.join('')).toContain(said(file ?? ''));

    // A file where the folder goes: nothing under it can be listed.
    const folder = join(process.env['SANDFORGE_JOURNAL_DIR'] ?? '', 'autopilot-runs');
    rmSync(folder, { recursive: true });
    writeFileSync(folder, '');
    err = [];
    await main(argv('--json', '--dry-run'));
    expect(err.join('')).toContain(said(folder));
    expect(err.join('')).toContain(unknown);
  });

  it('names its file, and the line that finds the records of a call whose answer was lost, its first', async () => {
    // Nothing answered, the summary named no file: the records the call may
    // have left were to look for by hand.
    const { create } = orgs();
    create.mockRejectedValue(
      Object.assign(new Error('read ECONNRESET'), { name: 'FetchError', code: 'ECONNRESET' }),
    );

    await main(argv('--json')).catch(() => undefined);

    const [file] = runFiles();
    expect(JSON.parse(out.join(''))).toMatchObject({
      runFile: file,
      result: { objectOutcomes: { Lead: { mayHaveWritten: true } } },
    });
    expect(err.join('')).toContain(
      'a call that created records of Lead broke once it was out, its answer never back: TGT may ' +
        'hold records of it that no count of the run holds. From ten minutes after the call, ' +
        `${commandOf('sync')} --remove ${typedWord(file ?? '')} --target TGT --sweep-list`,
    );
  });

  it('keeps what it created in a file a removal reads whole', async () => {
    orgs();
    await main(argv('--json'));

    const [file] = runFiles();
    const summary = JSON.parse(out.join('')) as { runFile: string; created: { Lead: string[] } };
    expect(summary.runFile).toBe(file);
    const run = readRunFile(readFileSync(file ?? '', 'utf8'));
    expect(run).toMatchObject({
      sourceOrgId: 'SRC',
      targetOrganizationId: '00D000000000001AAA',
      targetAlias: 'TGT',
      end: { status: 'success' },
    });
    expect(syncRemovalPlan(run ?? { created: [] })).toEqual([
      { objectApiName: 'Lead', ids: [...summary.created.Lead].reverse() },
    ]);
  });
});
