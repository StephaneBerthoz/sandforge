import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ForgeConfig, ForgeRunVerification } from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { nodeRunJournal } from '../src/modules/forge/ForgeRunJournal.js';
import { SampleSourceOrg } from '../src/test/sampleSourceOrg.js';
import { main } from './sandforge-clone';
import { loadOrg, makeConn } from './sfSession.js';
import {
  DESCRIBES,
  ROWS,
  RUN_USER,
  TARGET_ORG,
  rootsSource,
  sourceConn,
  targetConn,
} from './testing/cloneRootsWorld.js';

/*
 * What the line of a clone chooses, written at the head of its journal
 * whatever the clone starts from, and found there by the commands that read
 * the journal: the command played whole, then `--verify` of its journal
 * against a target that holds what it created.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

const ENERGY = "SELECT Id FROM Contact WHERE LastName = 'One'";
const OWNER = '005S00000000001AAA';
const OWNER_THERE = '005T00000000001AAA';

/** The choices the lines below give, and what the config of their run holds of them. */
const CHOICES = [
  ['--exclude', 'Contact.AccountId'],
  ['--map', 'Contact.Department=LastName'],
  ['--filter', "Case=Subject != 'None'"],
  ['--owner-map', `${OWNER}=${OWNER_THERE}`],
  ['--exclude-object', 'Opportunity'],
].flat();
const KEPT = {
  fieldExclusions: { Contact: ['AccountId'] },
  fieldMappings: { Contact: { Department: 'LastName' } },
  objectSoqlFilters: { Case: "Subject != 'None'" },
  ownerMappings: { [OWNER]: OWNER_THERE },
  excludedObjects: ['Opportunity'],
} satisfies Partial<ForgeConfig>;

let said: string[];
let printed: string;
let journalDir: string;

beforeEach(() => {
  said = [];
  printed = '';
  journalDir = mkdtempSync(join(tmpdir(), 'sandforge-clone-choices-'));
  vi.stubEnv('SANDFORGE_JOURNAL_DIR', journalDir);
  vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
    throw new ExitCalled(typeof code === 'number' ? code : undefined);
  });
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    printed += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    said.push(String(chunk));
    return true;
  });
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => {
    said.push(`${String(line)}\n`);
  });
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
  rmSync(journalDir, { recursive: true, force: true });
});

/** `conn`, describing an object as the verification asks it: whole, each name with its label. */
function describing(conn: ReturnType<typeof sourceConn>): ReturnType<typeof sourceConn> {
  const describe = async (name: string): Promise<unknown> => {
    const object = await conn.sobject(name).describe();
    const fields = object.fields.map((field) => ({ ...field, label: field.name }));
    return { ...object, label: name, fields };
  };
  return Object.assign(conn, { describe }) as unknown as ReturnType<typeof sourceConn>;
}

/** Run the command with `words` over the two connections, and return the code it stopped on. */
async function run(
  words: string[],
  target: ReturnType<typeof sourceConn>,
): Promise<number | undefined> {
  const source = describing(sourceConn(rootsSource()));
  vi.mocked(makeConn).mockImplementation((one) => (one.alias === 'SRC' ? source : target));
  printed = '';
  said = [];
  try {
    await main(['node', 'sandforge-clone.ts', ...words, '--target', 'TGT', '--json']);
    return undefined;
  } catch (err: unknown) {
    if (err instanceof ExitCalled) return err.code;
    throw err;
  }
}

/** The target, holding the user the line gives the records of another to. */
function targetWithTheOwner(): ReturnType<typeof sourceConn> {
  const { conn } = targetConn();
  const answer = conn.query.bind(conn) as unknown as (soql: string) => Promise<unknown>;
  const query = async (soql: string): Promise<unknown> =>
    / FROM User WHERE Id IN /.test(soql) && soql.includes(OWNER_THERE)
      ? { totalSize: 1, done: true, records: [{ Id: OWNER_THERE, IsActive: true }] }
      : answer(soql);
  return Object.assign(conn, { query }) as unknown as ReturnType<typeof sourceConn>;
}

/** Clone `what` from SRC with `choices`, and return the journal it kept. */
async function cloned(what: string[], choices: string[] = CHOICES): Promise<string> {
  const code = await run(
    [...what, '--source', 'SRC', '--skip-preflight', ...choices],
    targetWithTheOwner(),
  );
  expect({ code, said: code === undefined ? '' : said.join('') }).toEqual({
    code: undefined,
    said: '',
  });
  const dir = join(journalDir, 'forge-runs');
  const [journal] = readdirSync(dir).filter((name) => name.endsWith('.ndjson'));
  if (journal === undefined) throw new Error('the run kept no journal');
  return join(dir, journal);
}

/** The target as the clone of `journal` left it: its records, the lookups of `empty` with nothing in them. */
async function targetHolding(journal: string, empty: string[]) {
  const table = (await nodeRunJournal(journalDir).readAt(journal, 'all'))?.remap.table ?? {};
  const wrote = readFileSync(journal, 'utf8').match(/"at":"([^"]+)"/)?.[1] ?? '';
  const made = {
    CreatedDate: wrote,
    CreatedById: RUN_USER,
    LastModifiedDate: wrote,
    LastModifiedById: RUN_USER,
    SystemModstamp: wrote,
    IsDeleted: false,
  };
  const org = new SampleSourceOrg();
  for (const [name, { fields }] of Object.entries(DESCRIBES)) {
    org.columns.set(name, [...fields.map((field) => field.name), ...Object.keys(made)]);
    org.add(name);
  }
  for (const [name, rows] of rootsSource().rows) {
    for (const row of rows) {
      const id = table[String(row['Id'])];
      if (id === undefined) continue;
      const links = Object.entries(row).map(([field, value]) => [
        field,
        empty.includes(field) ? null : (table[String(value)] ?? value),
      ]);
      org.add(name, { ...Object.fromEntries(links), ...made, Id: id });
    }
  }
  return describing(sourceConn(org, DESCRIBES, TARGET_ORG));
}

describe('the choices of a clone, at the head of its journal', () => {
  it.each([
    ['one record', ['--record', ROWS.contactOfEnergyOne]],
    ['the records named', ['--record', ROWS.contactOfEnergyOne, '--record', ROWS.contactOfRetail]],
    ['the records of a query', ['--query', ENERGY]],
    ['whole tables', ['--object', 'Contact', '--object', 'Case', '--object', 'Account']],
    ['the whole org', ['--depth', 'all', '--yes']],
  ])('are there for a clone of %s', async (_, what) => {
    const journal = await cloned(what);

    const head = await nodeRunJournal(journalDir).headAt(journal);
    expect(head?.setupUnread).toBeUndefined();
    expect(head?.resume?.startedWith?.config).toMatchObject({
      ...KEPT,
      excludedObjects: expect.arrayContaining(KEPT.excludedObjects) as string[],
    });
  });

  it('are none there for a line that gives none', async () => {
    const journal = await cloned(['--record', ROWS.contactOfEnergyOne], []);

    const head = await nodeRunJournal(journalDir).headAt(journal);
    expect(Object.keys(head?.resume?.startedWith?.config ?? {})).not.toEqual(
      expect.arrayContaining(['fieldExclusions']),
    );
  });

  it.each([
    ['one record', ['--record', ROWS.contactOfEnergyOne]],
    ['the records of a query', ['--query', ENERGY]],
  ])(
    'tell --verify of the journal of a clone of %s which lookup it was to leave out',
    async (_, what) => {
      const journal = await cloned(
        [...what, '--depth', 'direct'],
        ['--exclude', 'Contact.AccountId'],
      );
      const target = await targetHolding(journal, ['AccountId']);

      const code = await run(['--verify', journal], target);

      const { result } = JSON.parse(printed) as { result: ForgeRunVerification };
      expect(
        result.objects.map(({ linksBroken, linksUnchecked }) => [linksBroken, linksUnchecked]),
      ).toEqual(result.objects.map(() => [0, undefined]));
      expect(result.verdict).toBe('verified');
      expect(code).toBeUndefined();
    },
  );

  it('leave a lookup emptied without a word counted among those that do not hold', async () => {
    const journal = await cloned(['--record', ROWS.contactOfEnergyOne, '--depth', 'direct'], []);
    const target = await targetHolding(journal, ['AccountId']);

    const code = await run(['--verify', journal], target);

    const { result } = JSON.parse(printed) as { result: ForgeRunVerification };
    expect(result.objects.find(({ objectApiName }) => objectApiName === 'Contact')).toMatchObject({
      linksBroken: 1,
    });
    expect(result.verdict).toBe('partial');
    expect(code).toBe(3);
  });
});
