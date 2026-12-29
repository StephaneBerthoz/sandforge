import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { LocalCopy } from '@sandforge/shared';
import {
  copiesJson,
  deleteLineOf,
  parseCopiesArgs,
  runCopies,
  type CopiesIo,
} from './dataopsCopies.js';
import { commandOf, typedWord } from './invocation.js';
import { main } from './sandforge-dataops.js';
import { main as backupMain } from './sandforge-backup.js';
import { loadOrg } from './sfSession.js';

vi.mock('./sfSession.js', () => ({ loadOrg: vi.fn() }));

const ORG = '00Dxx0000001234EAA';

/** A value a store holds of a record, which no line may print. */
const VALUE = 'jane.doe@example.com';

const made: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A journal folder, a space in its name, whose command-line store kept a snapshot of the org. */
function journal(): string {
  const root = mkdtempSync(join(tmpdir(), 'sandforge copies-cli-test-'));
  made.push(root);
  const store = join(root, 'backups');
  mkdirSync(store, { recursive: true });
  writeFileSync(
    join(store, 'snapshots.json'),
    JSON.stringify({
      'backup:cli-op-1': {
        value: JSON.stringify({
          operationId: 'cli-op-1',
          orgId: 'DEV-SB',
          organizationId: ORG,
          timestamp: '2026-11-19T10:00:00.000Z',
          totalRecords: 4,
          objects: [{ objectApiName: 'Contact', recordCount: 4 }],
          masking: { runId: 'r', templateId: 't', templateName: 'T', rules: [] },
        }),
        category: 'general',
      },
      'backup:cli-op-1:Contact': {
        value: JSON.stringify([{ Id: '003xx0000000001AAA', Email: VALUE }]),
        category: 'general',
      },
    }),
  );
  return root;
}

/** What a command wrote, and where. */
function capture(): CopiesIo & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, stdout: (text) => out.push(text), stderr: (text) => err.push(text) };
}

/** Thrown in place of `process.exit` by the line's refusals. */
function refuse(message: string): never {
  throw new Error(message);
}

describe('parseCopiesArgs', () => {
  it('reads the org, the instant, the store and --json', () => {
    expect(
      parseCopiesArgs(
        ['copies', '--org', 'DEV-SB', '--before', '2026-11-20T10:00:00+01:00', '--json'],
        refuse,
      ),
    ).toEqual({ org: 'DEV-SB', before: '2026-11-20T09:00:00.000Z', json: true });
    expect(parseCopiesArgs(['copies', '--org', ORG, '--store', '/s'], refuse)).toMatchObject({
      org: ORG,
      storeDir: resolve('/s'),
    });
  });

  it('refuses a line with no org, an instant that is not one, and a flag it does not read', () => {
    expect(() => parseCopiesArgs(['copies'], refuse)).toThrow(/copies needs --org/);
    expect(() =>
      parseCopiesArgs(['copies', '--org', 'DEV-SB', '--before', 'yesterday'], refuse),
    ).toThrow(/Not an instant: "yesterday"/);
    expect(() => parseCopiesArgs(['copies', '--org', 'DEV-SB', '--yes'], refuse)).toThrow(
      /not a flag this command reads/,
    );
  });
});

describe('deleteLineOf', () => {
  const copy = (patch: Partial<LocalCopy>): LocalCopy => ({
    kind: 'snapshot',
    id: 'cli-op-1',
    objects: [],
    ...patch,
  });

  it('gives a snapshot sandforge backup --delete, its store named when it is not the default', () => {
    expect(deleteLineOf(copy({ folder: '/j/backups' }), 'DEV-SB', '/j/backups')).toBe(
      `${commandOf('backup')} --delete cli-op-1`,
    );
    expect(deleteLineOf(copy({ folder: '/my store' }), 'DEV-SB', '/j/backups')).toBe(
      `${commandOf('backup')} --delete cli-op-1 --store ${typedWord('/my store')}`,
    );
  });

  it('gives a checkpoint sandforge checkpoint delete, and none to what goes with something else', () => {
    expect(
      deleteLineOf(copy({ kind: 'checkpoint', id: 'ck-20261120-080000-a1b2' }), 'DEV-SB', '/j'),
    ).toBe(`${commandOf('checkpoint')} delete --org DEV-SB --checkpoint ck-20261120-080000-a1b2`);
    expect(deleteLineOf(copy({ kind: 'rewind' }), 'DEV-SB', '/j')).toBeUndefined();
    expect(deleteLineOf(copy({ kind: 'environment' }), 'DEV-SB', '/j')).toBeUndefined();
  });
});

describe('runCopies', () => {
  it('names each copy of the org with its folder and the line that deletes it, never a value', async () => {
    const root = journal();
    const io = capture();

    const code = await runCopies({ org: 'DEV-SB', json: false }, io, {
      SANDFORGE_JOURNAL_DIR: root,
    });

    expect(code).toBe(0);
    const text = io.out.join('');
    expect(text).toContain(`what this machine keeps in clear of DEV-SB, read from ${root}`);
    expect(text).toContain(`  Organization Id(s): ${ORG}`);
    expect(text).toContain(
      '  snapshot  cli-op-1  2026-11-19T10:00:00.000Z  4 record(s)  Contact  (masking)',
    );
    expect(text).toContain(`    in ${join(root, 'backups')}`);
    expect(text).toContain(`    delete: ${commandOf('backup')} --delete cli-op-1\n`);
    expect(text).toContain("not read here: the editor's own backups");
    expect(text).not.toContain(VALUE);
  });

  it('answers --json with the copies, their delete lines, and what it does not read', async () => {
    const root = journal();
    const io = capture();

    await runCopies({ org: ORG, json: true }, io, { SANDFORGE_JOURNAL_DIR: root });

    const answer = JSON.parse(io.out.join('')) as ReturnType<typeof copiesJson>;
    expect(answer).toEqual({
      tool: 'sandforge-dataops',
      command: 'copies',
      org: ORG,
      organizationIds: [ORG],
      copies: [
        {
          kind: 'snapshot',
          id: 'cli-op-1',
          takenAt: '2026-11-19T10:00:00.000Z',
          records: 4,
          objects: ['Contact'],
          origin: 'masking',
          organizationId: ORG,
          folder: join(root, 'backups'),
          deleteLine: `${commandOf('backup')} --delete cli-op-1`,
        },
      ],
      unread: [],
      notRead: ["the editor's backups, which its DataOps panel lists"],
    });
  });

  it('says of a snapshot whose records are gone that there is nothing to put back, over the line that deletes it', async () => {
    const root = journal();
    const list = join(root, 'backups', 'snapshots.json');
    const kept = JSON.parse(readFileSync(list, 'utf8')) as Record<string, unknown>;
    delete kept['backup:cli-op-1:Contact'];
    writeFileSync(list, JSON.stringify(kept));
    const env = { SANDFORGE_JOURNAL_DIR: root };

    const io = capture();
    await runCopies({ org: ORG, json: false }, io, env);
    expect(io.out.join('')).toContain(
      '    no longer on this machine: Contact, nothing to put back\n' +
        `    delete: ${commandOf('backup')} --delete cli-op-1\n`,
    );

    const asJson = capture();
    await runCopies({ org: ORG, json: true }, asJson, env);
    expect(JSON.parse(asJson.out.join(''))).toMatchObject({
      copies: [{ id: 'cli-op-1', recordsGone: ['Contact'], nothingLeft: true }],
    });
  });

  it('says how to name an org kept under another alias when it finds nothing, and exits 3 on a folder it could not read', async () => {
    const root = journal();
    writeFileSync(join(root, 'backups', 'snapshots.json'), `{"backup:x": ${VALUE}`);
    const io = capture();

    const code = await runCopies({ org: 'NOBODY', json: false }, io, {
      SANDFORGE_JOURNAL_DIR: root,
    });

    expect(code).toBe(3);
    const text = io.out.join('');
    expect(text).toContain('no copy kept under NOBODY');
    expect(text).toContain(`not read: ${join(root, 'backups')} (does not parse)`);
    expect(text).not.toContain(VALUE);
  });
});

describe('sandforge dataops copies', () => {
  it('runs from the line of sandforge dataops, reaching no org', async () => {
    const root = journal();
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', root);
    let out = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      out += String(chunk);
      return true;
    });

    await main(['node', 'sandforge-dataops.ts', 'copies', '--org', 'DEV-SB']);

    vi.unstubAllEnvs();
    expect(loadOrg).not.toHaveBeenCalled();
    expect(process.exitCode ?? 0).toBe(0);
    expect(out).toContain(`delete: ${commandOf('backup')} --delete cli-op-1`);
  });
});

/**
 * The words a shell hands on from a line typedWord quoted: in single quotes,
 * a backslash escaping outside them, as a POSIX shell reads it; in double
 * quotes, a doubled quote standing for one and the backslashes doubled before
 * a quote halved, as a Windows program reads its command line.
 */
function shellWords(line: string, platform: NodeJS.Platform = process.platform): string[] {
  const windows = platform === 'win32';
  const quote = windows ? '"' : "'";
  const words: string[] = [];
  let word = '';
  let quoted = false;
  let started = false;
  for (let at = 0; at < line.length; at++) {
    const char = line[at];
    if (windows && char === '\\') {
      let run = 0;
      while (line[at + run] === '\\') run++;
      word += '\\'.repeat(line[at + run] === '"' ? run / 2 : run);
      at += run - 1;
      started = true;
    } else if (quoted) {
      if (char !== quote) word += char;
      else if (windows && line[at + 1] === '"') {
        word += '"';
        at++;
      } else quoted = false;
    } else if (char === quote) {
      quoted = true;
      started = true;
    } else if (char === '\\') {
      word += line[++at] ?? '';
      started = true;
    } else if (char === ' ') {
      if (started) words.push(word);
      word = '';
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (started) words.push(word);
  return words;
}

it('reads back each word as typedWord quotes it, on a POSIX shell and on Windows', () => {
  const words = [
    'plain',
    'my snapshots',
    "it's",
    'C:\\Users\\RUNNER~1\\a b',
    'say "hi"',
    'dir\\',
    'end\\ ',
  ];
  for (const platform of ['linux', 'win32'] as const) {
    const line = words.map((word) => typedWord(word, platform)).join(' ');
    expect({ platform, read: shellWords(line, platform) }).toEqual({ platform, read: words });
  }
});

describe('the delete lines of copies, run as printed', () => {
  /** A snapshot's metadata and one record, under the alias `org` of the Organization Id ORG. */
  const snapshotEntries = (id: string, org: string): Record<string, unknown> => ({
    [`backup:${id}`]: {
      value: JSON.stringify({
        operationId: id,
        orgId: org,
        organizationId: ORG,
        timestamp: '2026-11-19T10:00:00.000Z',
        totalRecords: 1,
        objects: [{ objectApiName: 'Contact', recordCount: 1 }],
      }),
      category: 'general',
    },
    [`backup:${id}:Contact`]: {
      value: JSON.stringify([{ Id: '003xx0000000001AAA', Email: VALUE }]),
      category: 'general',
    },
  });

  /** Run one printed line of `sandforge backup` as a shell hands its words on, and its exit. */
  async function runLine(line: string): Promise<{ code: number; out: string; err: string }> {
    const command = `${commandOf('backup')} `;
    expect(line.startsWith(command)).toBe(true);
    let out = '';
    let err = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      out += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      err += String(chunk);
      return true;
    });
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    process.exitCode = undefined;
    let code: number;
    try {
      await backupMain(['node', 'sandforge-backup.ts', ...shellWords(line.slice(command.length))]);
      code = typeof process.exitCode === 'number' ? process.exitCode : 0;
    } catch (thrown: unknown) {
      const exit = /^exit (\d+)$/.exec(thrown instanceof Error ? thrown.message : '');
      if (exit === null) throw thrown;
      code = Number(exit[1]);
    }
    vi.restoreAllMocks();
    process.exitCode = undefined;
    return { code, out, err };
  }

  it('deletes each snapshot its line names, of whatever alias the store took it under, reaching no org', async () => {
    const root = journal();
    const store = join(root, 'backups');
    writeFileSync(
      join(store, 'snapshots.json'),
      JSON.stringify({
        ...snapshotEntries('cli-op-1', 'DEV-SB'),
        ...snapshotEntries('cli-op-2', 'OLD-SB'),
      }),
    );
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', root);
    // Listed by the Organization Id: the copies of the org under any alias.
    const listed = capture();
    await runCopies({ org: ORG, json: true }, listed, { SANDFORGE_JOURNAL_DIR: root });
    const lines = (
      JSON.parse(listed.out.join('')) as { copies: Array<{ deleteLine?: string }> }
    ).copies.map((copy) => copy.deleteLine ?? '');
    expect(lines).toHaveLength(2);

    for (const line of lines) {
      const ran = await runLine(line);
      expect(ran.err).toBe('');
      expect(ran.code).toBe(0);
    }

    const after = capture();
    await runCopies({ org: ORG, json: false }, after, { SANDFORGE_JOURNAL_DIR: root });
    vi.unstubAllEnvs();
    expect(after.out.join('')).toContain(`no copy kept under ${ORG}`);
    expect(loadOrg).not.toHaveBeenCalled();
  });

  it('deletes a snapshot kept in a store of its own, under a folder a space is in, by the --store its line quotes', async () => {
    const root = journal();
    const own = join(root, 'my snapshots');
    mkdirSync(own, { recursive: true });
    writeFileSync(
      join(own, 'snapshots.json'),
      JSON.stringify(snapshotEntries('cli-op-3', 'DEV-SB')),
    );
    vi.stubEnv('SANDFORGE_JOURNAL_DIR', root);
    const listed = capture();
    await runCopies({ org: 'DEV-SB', storeDir: own, json: true }, listed, {
      SANDFORGE_JOURNAL_DIR: root,
    });
    const [line] = (
      JSON.parse(listed.out.join('')) as { copies: Array<{ deleteLine?: string }> }
    ).copies.map((copy) => copy.deleteLine ?? '');

    const ran = await runLine(line);

    vi.unstubAllEnvs();
    expect(line).toContain(`--store ${typedWord(own)}`);
    expect(ran.code).toBe(0);
    expect(ran.out).toContain('deleted cli-op-3');
    const again = capture();
    await runCopies({ org: 'DEV-SB', storeDir: own, json: false }, again, {
      SANDFORGE_JOURNAL_DIR: root,
    });
    expect(again.out.join('')).toContain('no copy kept under DEV-SB');
  });
});
