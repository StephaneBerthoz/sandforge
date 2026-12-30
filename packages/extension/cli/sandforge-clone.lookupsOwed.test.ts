import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection, DescribeSObjectResult } from 'jsforce';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { loadOrg, makeConn } from './sfSession.js';
import { selectRows, type FakeRow } from '../src/test/fakeSoql.js';
import { ForgeExecutor } from '../src/modules/forge/ForgeExecutor.js';
import { STOPPED_BEFORE_THEM } from '../src/modules/forge/stages/lookupsAtTheStop.js';
import { callsOutIn } from '../src/modules/sync/callsOut.js';
import { typedWord } from './invocation.js';
import { failureAnswer } from './jsonFailure.js';
import { main } from './sandforge-clone';

/*
 * The network goes between the insert of two contacts and the update that has
 * one report to the other. The command said `Pass 2: 0/1 resolved`, exited 0,
 * named neither contact, and refused its own journal to --resume.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const TARGET_ORG = '00D000000000002AAA';
const ACCOUNT = '001000000000001AAA';
const REPORT = '003000000000001AAA';
const BOSS = '003000000000002AAA';
/** The contact that reports, as the target names it. */
const REPORT_THERE = '003000000000900AAA';
const BOSS_THERE = '003000000000901AAA';

const field = (name: string, more: Record<string, unknown> = {}) => ({
  name,
  type: 'string',
  createable: true,
  updateable: true,
  nillable: true,
  referenceTo: [],
  relationshipName: null,
  cascadeDelete: false,
  ...more,
});
const lookup = (name: string, object: string) =>
  field(name, { type: 'reference', referenceTo: [object] });

const describes: Record<string, DescribeSObjectResult> = Object.fromEntries(
  [
    {
      name: 'Account',
      keyPrefix: '001',
      fields: [field('Name')],
      childRelationships: [
        { childSObject: 'Contact', field: 'AccountId', relationshipName: 'Contacts' },
      ],
    },
    {
      name: 'Contact',
      keyPrefix: '003',
      fields: [field('LastName'), lookup('AccountId', 'Account'), lookup('ReportsToId', 'Contact')],
      childRelationships: [],
    },
  ].map(({ fields, ...object }) => [
    object.name,
    {
      createable: true,
      recordTypeInfos: [],
      ...object,
      fields: [field('Id', { type: 'id', createable: false, updateable: false }), ...fields],
    } as unknown as DescribeSObjectResult,
  ]),
);

const ROWS: Record<string, FakeRow[]> = {
  Account: [{ Id: ACCOUNT, Name: 'Example' }],
  Contact: [
    { Id: REPORT, LastName: 'Report', AccountId: ACCOUNT, ReportsToId: BOSS },
    { Id: BOSS, LastName: 'Boss', AccountId: ACCOUNT, ReportsToId: null },
  ],
};

/** What an org dates the records of a call it takes. */
const MADE = {
  CreatedDate: '2026-10-14T08:00:00.000+0000',
  LastModifiedDate: '2026-10-14T08:00:00.000+0000',
};

/**
 * An org holding `tables`, that keeps what it is sent; the network may cut an
 * update, `cut` the code it fails with, once `updating` is told of it, as
 * `inserting` is of an insert.
 */
function fakeOrg(
  orgId: string,
  tables: Record<string, FakeRow[]>,
  told: { cut?: string; updating?: () => void; inserting?: (name: string) => void } = {},
) {
  const org = { network: told };
  const updated: Array<Record<string, unknown>> = [];
  const inserted: string[] = [];
  const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });
  const conn = {
    sobject: (name: string) => ({
      describe: async () => describes[name],
      create: async (records: FakeRow[]) => {
        inserted.push(name);
        org.network.inserting?.(name);
        return records.map((record, i) => {
          const id = `${describes[name].keyPrefix}00000000090${i}AAA`;
          (tables[name] ??= []).push({ ReportsToId: null, ...record, ...MADE, Id: id });
          return { id, success: true, errors: [] };
        });
      },
      update: async (records: FakeRow[]) => {
        org.network.updating?.();
        if (org.network.cut) {
          throw Object.assign(new Error('no network'), { code: org.network.cut });
        }
        return records.map((record) => {
          updated.push(record);
          Object.assign(tables[name].find(({ Id }) => Id === record['Id']) ?? {}, record);
          return { id: record['Id'], success: true, errors: [] };
        });
      },
    }),
    identity: async () => ({ user_id: '005000000000001AAA' }),
    describeGlobal: async () => ({
      sobjects: Object.values(describes).map(({ name, keyPrefix }) => ({ name, keyPrefix })),
    }),
    query: async (soql: string) => {
      if (soql === 'SELECT Id, IsSandbox FROM Organization LIMIT 1') {
        return page([{ Id: orgId, IsSandbox: true }]);
      }
      if (!/ FROM (Account|Contact)\b/.test(soql)) return page([]);
      // Of what a run reads with the dates, only what it is about to fill in.
      const looks = soql.includes('ReportsToId, LastModifiedDate');
      if (soql.includes('Date') && !looks) return page([]);
      const counted = /^SELECT COUNT\(\) FROM (\w+)$/.exec(soql);
      if (counted) return { ...page([]), totalSize: (tables[counted[1]] ?? []).length };
      return page(selectRows(tables, soql));
    },
    queryMore: async () => page([]),
    tooling: { query: async () => page([]), queryMore: async () => page([]) },
    request: async () => ({}),
    metadata: { read: async () => [] },
  };
  return Object.assign(org, { conn: conn as unknown as Connection, updated, inserted, tables });
}

describe('sandforge clone, the network gone as it sets its last lookup', () => {
  let dir: string;
  let said: string[];
  let target: ReturnType<typeof fakeOrg>;

  /** Clone the account from SRC to TGT; the exit code, 0 when the command ended by itself. */
  async function clone(...extra: string[]): Promise<number | undefined> {
    const line = `--record ${ACCOUNT} --depth direct --source SRC --target TGT --skip-preflight`;
    try {
      await main(['node', 'sandforge-clone.ts', ...line.split(' '), ...extra]);
      return 0;
    } catch (err: unknown) {
      if (err instanceof ExitCalled) return err.code;
      throw err;
    }
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    vi.setTimerTickMode('nextTimerAsync');
    dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-owed-'));
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
    said = [];
    target = fakeOrg(TARGET_ORG, {});
    const orgs = { SRC: fakeOrg('00D000000000001AAA', ROWS), TGT: target };
    vi.mocked(loadOrg).mockImplementation(async (alias) => ({
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    }));
    vi.mocked(makeConn).mockImplementation((org) => orgs[org.alias as 'SRC' | 'TGT'].conn);
    const say = (line: unknown): boolean => {
      said.push(String(line).trimEnd());
      return true;
    };
    vi.spyOn(console, 'log').mockImplementation(say);
    vi.spyOn(console, 'error').mockImplementation(say);
    vi.spyOn(process.stdout, 'write').mockImplementation(say);
    vi.spyOn(process.stderr, 'write').mockImplementation(say);
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new ExitCalled(typeof code === 'number' ? code : undefined);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  /** The journal the run said it writes. */
  const journalSaid = (): string => {
    const line = said.find((text) => text.startsWith('journal: ')) ?? '';
    return line.slice('journal: '.length, line.indexOf(' (--resume'));
  };

  it('notes the update while it is out, dated as it last went, for a rewind of the org to wait for', async () => {
    target.network.cut = 'ECONNRESET';
    const dates: Array<string | undefined> = [];
    target.network.updating = () => dates.push(callsOutIn(TARGET_ORG)[0]?.at);

    expect(await clone()).toBe(0);

    // The last update of each of the two passes got no answer: each may still be under way.
    const out = callsOutIn(TARGET_ORG);
    expect(out).toEqual(
      [1, 2].map(() =>
        expect.objectContaining({
          by: 'clone',
          doing: 'update',
          objectApiName: 'Contact',
          rows: 1,
        }),
      ),
    );
    // Dated by its fourth send, some seconds after the first.
    expect(dates).toHaveLength(8);
    expect(Date.parse(dates[3] ?? '')).toBeGreaterThan(Date.parse(dates[0] ?? ''));
    expect(out.map(({ at }) => at)).toContain(dates[3]);
  });

  it('waits, names the contact and its lookup, and gives the line that sets it, which does', async () => {
    target.network.cut = 'ECONNRESET';
    const summary = join(dir, 'summary.json');

    expect(await clone('--summary', summary)).toBe(0);

    // Three waits a pass: the org answers the read between the two, and may take the next update.
    expect(said.filter((line) => line.includes('[waiting] Contact: '))).toHaveLength(6);
    expect(said).toContain('status:  partial');
    const journal = journalSaid();
    expect(said).toContain(
      `Contact ${REPORT_THERE}: ReportsToId is not set, the call that sets it having failed each ` +
        `time it was sent to TGT. The same line with --resume ${typedWord(journal)} sets it.`,
    );
    const { result } = JSON.parse(readFileSync(summary, 'utf8')) as {
      result: { errors: Array<{ lookupsOwed?: unknown }> };
    };
    expect(result.errors.flatMap(({ lookupsOwed }) => lookupsOwed ?? [])).toEqual([
      {
        objectApiName: 'Contact',
        field: 'ReportsToId',
        count: 1,
        recordIds: [REPORT_THERE],
      },
    ]);

    // The network back, the line given sets the lookup and writes nothing else.
    target.network.cut = undefined;
    target.inserted.length = 0;
    said.length = 0;
    expect(await clone('--resume', journal)).toBe(0);
    expect(target.inserted).toEqual([]);
    expect(target.updated).toEqual([{ Id: REPORT_THERE, ReportsToId: BOSS_THERE }]);
    expect(said).toContain('status:  success');

    // Set, it is owed no more: there is nothing left to take up.
    said.length = 0;
    expect(await clone('--resume', journal)).toBe(1);
    expect(said.join('\n')).toContain('refused (RESUME_UNAVAILABLE)');
  });

  it.each([
    ['in its summary', []],
    ['with --json', ['--json']],
  ])(
    'names the lookup it owes when a long cut stops it, and one set by hand before it is taken up, %s',
    async (_, mode) => {
      // No call reaches the target: the run stops, and says how it goes on.
      target.network.cut = 'ENOTFOUND';
      expect(await clone(...mode)).toBe(1);

      const owed = `still to set: Contact.ReportsToId on 1 record(s): ${REPORT_THERE}`;
      const journal = journalSaid();
      expect(said.slice(-2)).toEqual([
        owed,
        expect.stringContaining(`--resume ${typedWord(journal)} writes what is left`),
      ]);

      // Someone gives the contact another manager before the network is back.
      target.network.cut = undefined;
      const report = target.tables['Contact'].find(({ Id }) => Id === REPORT_THERE);
      Object.assign(report ?? {}, {
        ReportsToId: '003000000000777AAA',
        LastModifiedDate: '2026-10-14T08:05:00.000+0000',
      });
      said.length = 0;
      expect(await clone('--resume', journal, ...mode)).toBe(0);

      expect(target.updated).toEqual([]);
      expect(said).toContain(
        'set to another record since the run left it empty, and left as it is: ' +
          `Contact.ReportsToId on 1 record(s): ${REPORT_THERE}`,
      );
      expect(said).not.toContain(owed);
    },
  );

  /** Ctrl-C, as the terminal sends it to the command. */
  const interrupt = (once: { mock: { calls: unknown[][] } }): void => {
    const [, stop] = once.mock.calls.find(([event]) => event === 'SIGINT') ?? [];
    (stop as () => void)();
  };

  it.each([
    ['before it goes again, the network having cut it', 'ECONNRESET', []],
    ['before it goes again, with --json', 'ECONNRESET', ['--json']],
    ['as the target answers it', undefined, []],
  ])(
    'names the lookup it leaves to set when Ctrl-C comes %s, and the line that sets it',
    async (_, cut, mode) => {
      const once = vi.spyOn(process, 'once');
      if (cut === undefined) {
        // Stopped by its last insert: no update of the second pass is sent.
        target.network.inserting = (name) => {
          if (name === 'Contact') interrupt(once);
        };
      } else {
        target.network.cut = cut;
        target.network.updating = () => interrupt(once);
      }

      expect(await clone(...mode)).toBe(130);

      const journal = journalSaid();
      const owed = `still to set: Contact.ReportsToId on 1 record(s): ${REPORT_THERE}`;
      expect(said.filter((line) => line.startsWith('still to set: '))).toEqual([owed]);
      expect(said.slice(-2)).toEqual([
        owed,
        expect.stringMatching(/^interrupted: the clone stopped before it was through; .*--remove/),
      ]);
      expect(said.at(-1)).toContain(
        `; the same line with --resume ${typedWord(journal)} writes what is left, and nothing twice`,
      );
      if (mode.length > 0) {
        const { result } = JSON.parse(said.find((line) => line.startsWith('{')) ?? '{}') as {
          result: {
            errors: Array<{ lookupsOwed?: unknown; samples: Array<{ messages: string[] }> }>;
          };
        };
        expect(result.errors.flatMap(({ lookupsOwed }) => lookupsOwed ?? [])).toEqual([
          { objectApiName: 'Contact', field: 'ReportsToId', count: 1, recordIds: [REPORT_THERE] },
        ]);
        // Every note of the lookup says what fills it in: none that it stays empty for good.
        expect(
          result.errors.flatMap(({ samples }) => samples.flatMap(({ messages }) => messages)),
        ).toEqual(result.errors.map(() => STOPPED_BEFORE_THEM));
      }

      // The line given sets the lookup, and writes nothing else.
      target.network = {};
      target.inserted.length = 0;
      target.updated.length = 0;
      said.length = 0;
      expect(await clone('--resume', journal)).toBe(0);
      expect(target.inserted).toEqual([]);
      expect(target.updated).toEqual([{ Id: REPORT_THERE, ReportsToId: BOSS_THERE }]);
      expect(said.filter((line) => line.startsWith('still to set: '))).toEqual([]);
    },
  );

  it.each([
    ['in its summary', []],
    ['with --json', ['--json']],
  ])(
    'says of a run a fault ended past its second object what it wrote and left to set, why, and how it goes on, %s',
    async (_, mode) => {
      // It ended on "FATAL:" and the frames of the stack, and named neither
      // what it had written nor the journal that takes it up.
      const passes = ForgeExecutor.prototype as unknown as {
        toldOfRefusedLookups(state: unknown): object;
      };
      const told = passes.toldOfRefusedLookups;
      const fault = vi.spyOn(passes, 'toldOfRefusedLookups').mockImplementation(function (
        this: unknown,
        state,
      ) {
        if (target.inserted.includes('Contact'))
          throw new Error('the read of the pass broke\nin two lines');
        return Reflect.apply(told, this, [state]) as object;
      });
      const summary = join(dir, 'summary.json');

      expect(await clone('--summary', summary, ...mode)).toBe(1);

      const journal = journalSaid();
      expect(said.join('\n')).not.toMatch(/FATAL|\n\s+at /);
      expect(said.slice(-3)).toEqual([
        `still to set: Contact.ReportsToId on 1 record(s): ${REPORT_THERE}`,
        `the clone stopped on an error; what it created is kept in ${summary}, and --remove ` +
          `${typedWord(summary)} deletes it; the same line with --resume ${typedWord(journal)} ` +
          'writes what is left, and nothing twice',
        'failed: the read of the pass broke in two lines',
      ]);
      expect(said.join('\n')).toContain('status:  failure');
      const done = {
        journal,
        error: expect.stringContaining('the read of the pass broke'),
        result: { status: 'failure', successCount: 3 },
      };
      expect(JSON.parse(readFileSync(summary, 'utf8'))).toMatchObject(done);
      // Its answer, written as it exits: why, then the same summary.
      expect(said.filter((line) => line.startsWith('{'))).toEqual([]);
      expect(
        failureAnswer({ tool: 'sandforge-clone', exitCode: 1, stderr: said.join('\n') }),
      ).toMatchObject({
        refused: { code: 'FAILED', message: 'failed: the read of the pass broke in two lines' },
        ...done,
      });

      // The line given sets the lookup, and writes nothing else.
      fault.mockRestore();
      target.inserted.length = 0;
      expect(await clone('--resume', journal)).toBe(0);
      expect(target.inserted).toEqual([]);
      expect(target.updated).toEqual([{ Id: REPORT_THERE, ReportsToId: BOSS_THERE }]);
    },
  );
});
