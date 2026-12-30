import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ForgeGraph } from '@sandforge/shared';

vi.mock('../src/core/connection/sfRun.js', () => ({ askSf: vi.fn() }));
vi.mock('./sfSession.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./sfSession.js')>();
  return { ...actual, loadOrg: vi.fn(), makeConn: vi.fn() };
});

import { forgeRunFingerprint } from '../src/modules/forge/runFingerprint.js';
import { cliRunSetup, main, parseArgs } from './sandforge-clone';
import { loadOrg, makeConn } from './sfSession.js';
import {
  ROWS,
  SOURCE_ORG,
  TARGET_ORG,
  rootsSource,
  sentNames,
  sourceConn,
  targetConn,
} from './testing/cloneRootsWorld.js';

/*
 * `--resume` of a clone a version before 1.96.0 began: asked to anonymize
 * everything, it was held to the fields its template lists, and copied the
 * others as read. Its journal is that of a run of today, its graph and its
 * fingerprint put back as that version wrote them.
 */

/** Thrown in place of `process.exit` so a test can read the code it was given. */
class ExitCalled extends Error {
  constructor(readonly code: number | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

/** The lists of the template: nothing of the account, nor of its contacts. */
const LISTS = [
  { objectApiName: 'Account', fieldNames: [] as string[] },
  { objectApiName: 'Contact', fieldNames: [] as string[] },
];

let said: string[];
let printed: string;
let journalDir: string;

beforeEach(() => {
  said = [];
  printed = '';
  journalDir = mkdtempSync(join(tmpdir(), 'sandforge-clone-taken-up-'));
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
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(journalDir, { recursive: true, force: true });
});

/** The clone of the first account from the template, everything asked for. */
function line(...extra: string[]): string[] {
  const template = join(journalDir, 'accounts.json');
  writeFileSync(
    template,
    JSON.stringify({
      id: 'tpl-1',
      name: 'Accounts',
      description: '',
      config: {
        inputMode: 'record',
        recordId: ROWS.energyOne,
        depth: 'direct',
        anonymizePII: true,
        skipEmpty: true,
        batchSize: 'auto',
      },
      anonymization: { rules: {}, fields: LISTS },
      objectCount: 2,
      recordCount: 3,
      createdAt: '2026-10-01T08:00:00.000Z',
      lastUsedAt: '2026-10-01T08:00:00.000Z',
    }),
  );
  const flags = ['--anonymize-everything', '--skip-preflight', '--json'];
  return ['--source', 'SRC', '--target', 'TGT', '--template', template, ...flags, ...extra];
}

/** Run the line, `stopAt` the object whose first call interrupts it, and give its code and what the target was sent. */
async function run(words: string[], stopAt?: string) {
  let interrupted = false;
  const source = sourceConn(rootsSource());
  const target = targetConn((call) => {
    said.push(`<call ${call.name}>\n`);
    if (call.name !== stopAt || interrupted) return;
    interrupted = true;
    process.emit('SIGINT', 'SIGINT');
  });
  vi.mocked(loadOrg).mockImplementation(async (alias) => ({
    alias,
    username: '',
    instanceUrl: `https://${alias.toLowerCase()}.example.com`,
    accessToken: 'token',
  }));
  vi.mocked(makeConn).mockImplementation((org) => (org.alias === 'SRC' ? source : target.conn));
  said = [];
  printed = '';
  let code: number | undefined;
  try {
    await main(['node', 'sandforge-clone.ts', ...words]);
  } catch (err: unknown) {
    if (!(err instanceof ExitCalled)) throw err;
    code = err.code;
  }
  return { code, creates: target.creates, said: said.join('') };
}

/** The journal of the run just stopped. */
function journalOfTheRun(): string {
  const dir = join(journalDir, 'forge-runs');
  const [journal] = readdirSync(dir).filter((name) => name.endsWith('.ndjson'));
  if (journal === undefined) throw new Error('the run kept no journal');
  return join(dir, journal);
}

/** The journal's head as a version before 1.96.0 wrote it: `selected` of each object, held to the template's lists. */
function asBegunBefore(journal: string, selected: Record<string, string[]>): void {
  const [first = '', ...rest] = readFileSync(journal, 'utf8').split('\n');
  const head = JSON.parse(first) as {
    run: { resume: { fingerprint: string; startedWith: { graph: ForgeGraph } } };
  };
  const { graph } = head.run.resume.startedWith;
  delete graph.leftAsChosen;
  for (const node of graph.nodes) node.anonymizeFields = selected[node.objectApiName] ?? [];
  const args = parseArgs(['node', 'sandforge-clone.ts', ...line()]);
  head.run.resume.fingerprint = forgeRunFingerprint(
    graph,
    cliRunSetup({ ...args, anonymizeFields: LISTS }, TARGET_ORG, { sourceOrgId: SOURCE_ORG }),
  );
  writeFileSync(journal, [JSON.stringify(head), ...rest].join('\n'));
}

describe('a clone --resume takes up that a version before 1.96.0 began held to the fields of its template', () => {
  it('anonymizes every personal field in what is left, and says before it writes what the first part copied', async () => {
    expect((await run(line(), 'Account')).code).toBe(130);
    const journal = journalOfTheRun();
    asBegunBefore(journal, {});

    const taken = await run(line('--resume', journal));

    expect(taken.code).toBeUndefined();
    const contacts = sentNames(taken.creates)['Contact'] ?? [];
    expect(contacts).toHaveLength(2);
    expect(contacts).not.toContain('One');
    expect(contacts).not.toContain('One bis');
    const words =
      'the records this run has already written to TGT hold these personal fields as SRC holds ' +
      'them; it anonymizes them in what it has left to write:\n  Account: Name\n';
    expect(taken.said).toContain(words);
    expect(taken.said.indexOf(words)).toBeLessThan(taken.said.indexOf('<call Contact>'));
    expect(JSON.parse(printed)).toMatchObject({
      copiedAsReadBefore: { objects: [{ objectApiName: 'Account', fields: ['Name'] }] },
    });
  });

  it('goes on anonymizing a field its first part anonymized, which nothing names any more', async () => {
    expect((await run(line(), 'Account')).code).toBe(130);
    const journal = journalOfTheRun();
    asBegunBefore(journal, { Account: ['Name'], Contact: ['LastName', 'Department'] });

    const taken = await run(line('--resume', journal));

    expect(taken.code).toBeUndefined();
    const contacts = taken.creates.filter(({ name }) => name === 'Contact').flatMap((c) => c.rows);
    expect(contacts).toHaveLength(2);
    expect(contacts.map((row) => row['Department'])).not.toContain('Sales');
    expect(JSON.parse(printed)).toMatchObject({
      anonymizedFields: { Contact: ['Department', 'LastName'] },
    });
  });

  it('takes up one of this version as it began, with nothing more to say', async () => {
    expect((await run(line(), 'Account')).code).toBe(130);

    const taken = await run(line('--resume', journalOfTheRun()));

    expect(taken.code).toBeUndefined();
    expect(taken.said).not.toContain('already written to TGT');
    expect(JSON.parse(printed)).not.toHaveProperty('copiedAsReadBefore');
  });
});
