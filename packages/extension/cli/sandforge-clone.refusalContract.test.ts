/**
 * Every refusal of `sandforge-clone` before its first write, played the four
 * ways a pipeline meets it (`testing/refusalContract.ts`): its exit code, its
 * JSON and its line, no record Id said and nothing written, a clone of the
 * records a query chooses run whole against a source that answers as the org
 * does and a target that creates what it is sent (`testing/cloneRootsWorld.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connection } from 'jsforce';

vi.mock('../src/core/connection/sfRun.js', () => ({
  askSf: vi.fn(() => {
    throw new Error('sf reached');
  }),
}));
vi.mock('./sfSession.js', async (original) => ({
  ...(await original<typeof import('./sfSession.js')>()),
  loadOrg: vi.fn(),
  makeConn: vi.fn(),
}));

import { loadOrg, makeConn } from './sfSession.js';
import { SfSessionError } from './sfFailure.js';
import { FAILED_EXIT } from './exitCodes.js';
import { endOfAThrow, main } from './sandforge-clone.js';
import {
  LIMITS,
  ROWS,
  rootsSource,
  sourceConn,
  sourceId,
  targetConn,
  volumeSource,
  type TargetSetup,
} from './testing/cloneRootsWorld.js';
import {
  BAD_LINE_EXIT,
  endingAs,
  playRefusal,
  playRow,
  recordWrites,
  type ArrangedOrgs,
  type RefusalRow,
} from './testing/refusalContract.js';

const ENERGY = "SELECT Id FROM Account WHERE Industry = 'Energy'";

/** The orgs of one play, each way they can be told apart. */
interface CloneOrgs {
  /** A source of so many accounts and contacts, in place of the three accounts of the world. */
  volume?: { accounts: number; contacts: number };
  /** How the target is set up besides what it creates. */
  target?: TargetSetup;
  /** What the target's Organization record says, in place of a sandbox; `unread` when it will not say. */
  kind?: { IsSandbox: boolean; OrganizationType?: string } | 'unread';
  /**
   * Why sf could not show TGT, when it could not: made as sf is asked, as
   * the real one is, which notes its code as it is made.
   */
  session?: () => SfSessionError;
  /**
   * Whether the first account holds a file of 2 KB; `links unread` when the
   * source will not answer the links of the files of the records.
   */
  file?: boolean | 'links unread';
  /** What the source answers when asked how it classifies its fields; none are classified without it. */
  classificationRefused?: string;
}

const page = (records: unknown[]) => ({ totalSize: records.length, done: true, records });

/**
 * The source, its first account holding a file of 2 KB: its link and its
 * version answered, unless `linksUnread`, when the query of the links fails.
 */
function withAFile(conn: Connection, linksUnread = false): Connection {
  // Its own, as it was: the clone puts a counter of its requests in its place.
  const ownRequest = conn.request.bind(conn) as (request: unknown) => Promise<unknown>;
  return new Proxy(conn, {
    get(source, property, receiver) {
      if (property !== 'request') return Reflect.get(source, property, receiver) as unknown;
      return async (request: { soql?: string }) => {
        const soql = request?.soql ?? '';
        if (/ FROM ContentDocumentLink /.test(soql)) {
          if (linksUnread) {
            throw new Error('QUERY_TIMEOUT: Your query request was running for too long.');
          }
          return page([
            {
              ContentDocumentId: '069000000000001AAA',
              LinkedEntityId: ROWS.energyOne,
              ShareType: 'V',
              Visibility: 'AllUsers',
            },
          ]);
        }
        if (/ FROM ContentVersion /.test(soql)) {
          return page([
            {
              Id: '068000000000001AAA',
              ContentDocumentId: '069000000000001AAA',
              Title: 'Spec',
              PathOnClient: 'spec.pdf',
              ContentSize: 2048,
              ContentLocation: 'S',
              SharingPrivacy: 'N',
            },
          ]);
        }
        if (/ FROM Attachment /.test(soql)) return page([]);
        return ownRequest(request);
      };
    },
  });
}

/** Both orgs answering for SRC and TGT, set up as `over` says. */
function cloneOrgs(over: CloneOrgs = {}): ArrangedOrgs {
  const writes: string[] = [];
  const source = over.volume
    ? volumeSource(over.volume.accounts, over.volume.contacts)
    : rootsSource();
  const target = targetConn(undefined, over.target).conn;
  // What the target says it is, when it is no sandbox.
  const typed =
    over.kind === undefined
      ? target
      : (new Proxy(target, {
          get(conn, property, receiver) {
            if (property !== 'query') return Reflect.get(conn, property, receiver) as unknown;
            return async (soql: string) => {
              if (!/FROM Organization/.test(soql)) return conn.query(soql);
              if (over.kind === 'unread') {
                throw new Error('INSUFFICIENT_ACCESS: the user cannot read Organization');
              }
              return page([{ Id: '00D000000000002AAA', ...over.kind }]);
            };
          },
        }) as Connection);
  const answered = sourceConn(source);
  const { classificationRefused } = over;
  const read =
    classificationRefused === undefined
      ? answered
      : (Object.assign(Object.create(answered) as object, {
          tooling: {
            ...answered.tooling,
            query: async (soql: string) => {
              if (/FROM FieldDefinition/.test(soql)) throw new Error(classificationRefused);
              return page([]);
            },
          },
        }) as unknown as Connection);
  const conns: Record<string, Connection> = {
    SRC: recordWrites(
      over.file === undefined || over.file === false
        ? read
        : withAFile(read, over.file === 'links unread'),
      writes,
    ),
    TGT: recordWrites(typed, writes),
  };
  vi.mocked(loadOrg).mockImplementation(async (alias) => {
    if (alias === 'TGT' && over.session !== undefined) throw over.session();
    return {
      alias,
      username: '',
      instanceUrl: `https://${alias.toLowerCase()}.example.com`,
      accessToken: 'token',
    };
  });
  vi.mocked(makeConn).mockImplementation((org) => conns[org.alias] as Connection);
  return { writes };
}

/** A clone of the records `query` chooses from SRC to TGT, or of none it names, with `extra`. */
const lineOf = (query: string | undefined, ...extra: string[]): string[] => [
  ...(query === undefined ? [] : ['--query', query]),
  '--source',
  'SRC',
  '--target',
  'TGT',
  '--skip-preflight',
  ...extra,
];

/** The clone's `main`, ending as its own last lines end an error thrown out of it. */
const run = endingAs(main, endOfAThrow);

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-clone-contract-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', dir);
  // No sf on the PATH: a test that reached it would fail, never run it.
  vi.stubEnv('PATH', dir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

/** The table: each refusal a clone meets before its first write, with the orgs it meets it on. */
const TABLE: Array<RefusalRow & { orgs?: CloneOrgs }> = [
  {
    name: 'a flag it does not read',
    code: 'USAGE',
    line: lineOf(ENERGY, '--no-such-flag'),
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'refused', exit: BAD_LINE_EXIT },
    coded: false,
  },
  {
    name: 'a query that cannot choose the records it clones',
    code: 'ROOTS_QUERY_REFUSED',
    line: lineOf('SELECT Id FROM Account OFFSET 5'),
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'refused', exit: BAD_LINE_EXIT },
    coded: true,
  },
  {
    // Refused before any org is reached: the target's connection took the
    // source's place, and the clone read and wrote the one org.
    name: 'one alias given as the source and the target',
    code: 'USAGE',
    line: ['--query', ENERGY, '--source', 'TGT', '--target', 'TGT', '--skip-preflight'],
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'refused', exit: BAD_LINE_EXIT },
    coded: false,
  },
  {
    name: 'a target sf does not know',
    code: 'ORG_UNKNOWN',
    line: lineOf(ENERGY),
    orgs: {
      session: () =>
        new SfSessionError(
          'TGT',
          'sf does not know TGT: run "sf alias list" to see the aliases it knows.',
          'ORG_UNKNOWN',
        ),
    },
    exit: FAILED_EXIT,
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: false,
  },
  {
    name: 'a production target',
    code: 'PRODUCTION_TARGET',
    line: lineOf(ENERGY),
    orgs: { kind: { IsSandbox: false, OrganizationType: 'Enterprise Edition' } },
    exit: FAILED_EXIT,
    // Read all the same, which only reads, and named, as a seed's dry run names it.
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: false,
  },
  {
    name: 'a target that will not say what org it is',
    code: 'ORG_UNTYPED',
    line: lineOf(ENERGY),
    orgs: { kind: 'unread' },
    exit: FAILED_EXIT,
    // Refused as the real run is, as a seed's and a sync's dry runs refuse one.
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    // Its line names its code: the clone ended it on "FATAL:" and the stack.
    coded: true,
  },
  {
    name: 'a query that chooses no record',
    code: 'NO_ROOTS',
    refusalClass: 'ForgeRunGateError',
    line: lineOf("SELECT Id FROM Account WHERE Industry = 'Mining'"),
    exit: FAILED_EXIT,
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'a record that is not in the source',
    code: 'NO_ROOTS',
    refusalClass: 'ForgeRunGateError',
    line: lineOf(undefined, '--record', sourceId('001', 999)),
    exit: FAILED_EXIT,
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'an object left out that the source has none of',
    code: 'OBJECT_NAME_UNMATCHED',
    line: lineOf(ENERGY, '--exclude-object', 'Contacts'),
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'a query that chooses more records than --max-roots',
    code: 'ROOTS_EXCEEDED',
    refusalClass: 'ForgeRunGateError',
    line: lineOf('SELECT Id FROM Account', '--max-roots', '2'),
    exit: FAILED_EXIT,
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'records that reach more than --max-read-total',
    code: 'READ_BOUND_EXCEEDED',
    refusalClass: 'ForgeRunGateError',
    line: lineOf(ENERGY, '--max-read-total', '3'),
    exit: FAILED_EXIT,
    dryRun: { as: 'refused', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'more records than --max-total',
    code: 'MAX_TOTAL_EXCEEDED',
    refusalClass: 'ForgeRunGateError',
    line: lineOf('SELECT Id FROM Account', '--max-total', '100'),
    orgs: { volume: { accounts: 41, contacts: 1_200 } },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'automation the target runs on insert, not accepted',
    code: 'AUTOMATION_NOT_ACCEPTED',
    refusalClass: 'ForgeRunGateError',
    line: lineOf(ENERGY),
    orgs: { target: { taskOnContact: true } },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'more data storage than the target has left',
    code: 'STORAGE_EXCEEDED',
    refusalClass: 'ForgeRunGateError',
    line: lineOf(ENERGY),
    orgs: { target: { limits: { ...LIMITS, DataStorageMB: { Max: 5, Remaining: 0 } } } },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'files past the file storage the target has left',
    code: 'FILE_STORAGE_EXCEEDED',
    refusalClass: 'ForgeFilesRefusedError',
    line: lineOf(ENERGY, '--files'),
    orgs: {
      file: true,
      target: { limits: { ...LIMITS, FileStorageMB: { Max: 20, Remaining: 0 } } },
    },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'files of the records it could not all look up in the source',
    code: 'FILES_UNREAD',
    refusalClass: 'ForgeFilesRefusedError',
    line: lineOf(ENERGY, '--files'),
    orgs: { file: 'links unread' },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'files, the file storage the target has left unread',
    code: 'FILE_STORAGE_UNREAD',
    refusalClass: 'ForgeFilesRefusedError',
    line: lineOf(ENERGY, '--files'),
    // Its limits say the storage of its records, and nothing of its files.
    orgs: { file: true, target: { limits: { ...LIMITS, FileStorageMB: { Max: 20 } } } },
    exit: FAILED_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    name: 'objects it anonymizes whose classification the source would not give',
    code: 'CLASSIFICATION_UNREAD',
    line: lineOf(ENERGY, '--anonymize'),
    orgs: { classificationRefused: "sObject type 'FieldDefinition' is not supported." },
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'listed', exit: FAILED_EXIT },
    coded: true,
  },
  {
    // Refused on its line, before any org: Sync refuses the same files under
    // FILES_NOT_ACCEPTED, exit 1, once it read the orgs.
    name: 'files the run anonymizes, not accepted as they are',
    code: 'USAGE',
    line: lineOf(ENERGY, '--files', '--anonymize'),
    exit: BAD_LINE_EXIT,
    dryRun: { as: 'refused', exit: BAD_LINE_EXIT },
    coded: false,
  },
];

describe('sandforge-clone, refused before its first write, the four ways a pipeline meets it', () => {
  it.each(TABLE)('$name: $code', async (row) => {
    const orgs = row.orgs ?? {};

    const breaches = await playRefusal(
      { tool: 'sandforge-clone', run, arrange: () => cloneOrgs(orgs) },
      row,
    );

    expect(breaches).toEqual(row.known ?? []);
  });
});

describe('sandforge-clone, the refusal its dry run names, in the words its real run is refused in', () => {
  it.each(['PRODUCTION_TARGET', 'FILES_UNREAD', 'FILE_STORAGE_UNREAD', 'FILE_STORAGE_EXCEEDED'])(
    '%s',
    async (code) => {
      const row = TABLE.find((each) => each.code === code)!;
      const plays = await playRow(
        { tool: 'sandforge-clone', run, arrange: () => cloneOrgs(row.orgs ?? {}) },
        row,
      );
      const answer = (mode: string) =>
        JSON.parse(plays.find((play) => play.mode === mode)!.run.stdout) as {
          refused?: { code: string; message: string };
          wouldBeRefused?: string[];
          wouldBeRefusedCodes?: string[];
        };

      const dry = answer('dry run --json');
      const real = answer('real run --json');

      expect(real.refused?.code).toBe(code);
      expect(dry.wouldBeRefused?.[dry.wouldBeRefusedCodes?.indexOf(code) ?? -1]).toBe(
        real.refused?.message,
      );
    },
  );
});

describe('sandforge-clone, a target that will not say what org it is', () => {
  it('is refused in the words Seed and Sync refuse one in, its dry run as its real run, no stack said', async () => {
    const row = TABLE.find((each) => each.code === 'ORG_UNTYPED')!;

    const plays = await playRow(
      { tool: 'sandforge-clone', run, arrange: () => cloneOrgs(row.orgs ?? {}) },
      row,
    );

    for (const { mode, run: ran } of plays) {
      // It ended on "FATAL:" and the stack of the error, which read as a crash of the command.
      expect(ran.stderr, mode).not.toMatch(/FATAL|\n\s+at /);
      expect(ran.stderr, mode).toContain(
        'refused (ORG_UNTYPED): TGT would not show its Organization record (INSUFFICIENT_ACCESS: ' +
          'the user cannot read Organization), and sandforge clone writes to no org it cannot ' +
          'tell from a production one. Reading it takes the View Setup and Configuration ' +
          'permission: give it to the user the alias signs in as, or name an alias of a user ' +
          'who has it. Nothing was written.\n',
      );
    }
  });
});

describe('sandforge-clone, a source that will not say how it classifies its fields', () => {
  const orgs = { classificationRefused: "sObject type 'FieldDefinition' is not supported." };
  const played = async (...accepting: string[]) => {
    const row = TABLE.find((each) => each.code === 'CLASSIFICATION_UNREAD')!;
    return playRow(
      { tool: 'sandforge-clone', run, arrange: () => cloneOrgs(orgs) },
      { ...row, line: [...row.line, ...accepting] },
    );
  };

  it('is refused with what the org answered, the access to give and the flag that accepts its objects', async () => {
    for (const { mode, run: ran } of await played()) {
      const said = ran.stdout + ran.stderr;
      expect(said, mode).toContain(orgs.classificationRefused);
      expect(said, mode).toContain('the permission View Setup and Configuration');
      expect(said, mode).toContain(
        '--accept-unread-classification Account,Contact,Opportunity,Case.',
      );
    }
  });

  it('is cloned once they are accepted by name, saying what goes as read', async () => {
    const plays = await played(
      '--accept-unread-classification',
      'Account,Contact,Opportunity,Case',
    );

    for (const { mode, run: ran, writes } of plays) {
      expect(ran.stdout + ran.stderr, mode).not.toContain('CLASSIFICATION_UNREAD');
      expect(ran.stdout + ran.stderr, mode).toContain(
        'a field the source org alone classifies as personal in Setup is written as the source ' +
          'holds it',
      );
      expect(writes.length > 0, mode).toBe(!mode.startsWith('dry run'));
    }
  });
});

describe('sandforge-clone, one alias given as the source and the target', () => {
  it('is refused before any org is reached, its dry run as its real run, the way out named', async () => {
    const row = TABLE.find((each) => each.name === 'one alias given as the source and the target')!;
    vi.mocked(loadOrg).mockClear();

    const plays = await playRow(
      { tool: 'sandforge-clone', run, arrange: () => cloneOrgs(row.orgs ?? {}) },
      row,
    );

    expect(vi.mocked(loadOrg)).not.toHaveBeenCalled();
    for (const { mode, run: ran } of plays) {
      expect(ran.stderr, mode).toContain(
        '--source and --target both name TGT: a clone reads its records in one org and writes ' +
          'copies of them in another. Give --target the alias of the org to copy into. Nothing ' +
          'was read or written.\n',
      );
    }
  });
});

describe('sandforge-clone, the price of the files it copies', () => {
  it('is in what its gate announces of the target, its insert, its two reads back, its sharing and its date', async () => {
    const priced = async (...files: string[]): Promise<number> => {
      const plays = await playRow(
        { tool: 'sandforge-clone', run, arrange: () => cloneOrgs({ file: true }) },
        { ...TABLE[0]!, line: lineOf(ENERGY, ...files) },
      );
      const dry = JSON.parse(plays.find(({ mode }) => mode === 'dry run --json')!.run.stdout) as {
        apiRequests: { target: { estimate: number } };
      };
      return dry.apiRequests.target.estimate;
    };

    // The file storage the target has left is read before the gate, a request more.
    expect(await priced('--files')).toBe((await priced()) + 5 + 1 + 1);
  });
});
