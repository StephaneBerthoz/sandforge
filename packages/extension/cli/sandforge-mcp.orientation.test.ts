import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  cloneRan,
  fakeId,
  removedFromJournal,
  runFile,
} from '../src/modules/audit/orgInventory.fixtures.js';
import { main as auditMain, type LeftDeps } from './sandforge-audit.js';
import { READ_ONLY_VARIABLE, WRITE_ORGS_VARIABLE, type WriteOrgs } from './mcpWriteOrgs.js';
import type { OrgListReader, RunTakeBack } from './mcpOrientation.js';
import {
  HANDSHAKE_VERSIONS,
  TOOLS,
  serve,
  type CommandRun,
  type CommandRunner,
  type Script,
} from './sandforge-mcp.js';

/*
 * The two tools an agent orients itself by, driven as a client drives them:
 * `orgs`, the CLI's orgs by alias and whether SandForge writes there, and
 * `runs_left`, what SandForge left in an org, each run with the call of this
 * server that takes it back. The audit's answer is the real one, of runs kept
 * on disk as the scripts keep them; the calls it offers are made, and the
 * scripts they would run are read off a spy. The last test starts the server
 * for real, with a fake sf of its own on its PATH.
 */

type Message = Record<string, unknown> & {
  id?: string | number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
};

interface CallResult {
  content: Array<{ type: string; text: string }>;
  structuredContent: Record<string, unknown>;
  isError: boolean;
}

const textOf = (result: CallResult): string => result.content[0]?.text ?? '';
const codeOf = (result: CallResult): unknown =>
  (result.structuredContent.refusal as { code?: unknown } | undefined)?.code;

const ORG = '00D000000000001AAA';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A folder of the test's own, its name holding a space and a quote as a user's home may. */
function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "sandforge orientation o'q-"));
  dirs.push(dir);
  return dir;
}

/** A client of a server over `run`, with `writeOrgs` and the CLI's list `listOrgs` gives. */
function client(
  run: CommandRunner,
  options: { writeOrgs?: WriteOrgs; listOrgs?: OrgListReader; journalDir?: string } = {},
) {
  const input = new PassThrough();
  const waiting: Array<{ id: unknown; resolve: (m: Message) => void }> = [];
  const serving = serve({
    input,
    send: (line) => {
      const message = JSON.parse(line) as Message;
      for (const waiter of waiting.splice(0)) {
        if (waiter.id === message.id) waiter.resolve(message);
        else waiting.push(waiter);
      }
    },
    runCommand: run,
    log: () => undefined,
    journalDir: options.journalDir ?? folder(),
    ...(options.writeOrgs !== undefined ? { writeOrgs: options.writeOrgs } : {}),
    ...(options.listOrgs !== undefined ? { listOrgs: options.listOrgs } : {}),
  });
  let next = 1;
  const request = (method: string, params?: unknown): Promise<Message> => {
    const id = next++;
    return new Promise((resolve) => {
      waiting.push({ id, resolve });
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  };
  const call = async (name: string, args: Record<string, unknown>): Promise<CallResult> => {
    const answer = await request('tools/call', { name, arguments: args });
    expect(answer.error, JSON.stringify(answer.error)).toBeUndefined();
    return answer.result as unknown as CallResult;
  };
  return {
    request,
    call,
    initialized: () =>
      request('initialize', {
        protocolVersion: HANDSHAKE_VERSIONS[0],
        capabilities: {},
        clientInfo: { name: 'test', version: '0' },
      }),
    close: async () => {
      input.end();
      await serving.done;
    },
  };
}

/** The CLI's list: two orgs by alias, and one with none. */
const LIST = {
  status: 0,
  result: {
    scratchOrgs: [],
    nonScratchOrgs: [
      { alias: 'DEV', username: 'dev@example.invalid', isSandbox: true },
      {
        alias: 'PROD',
        username: 'prod@example.invalid',
        isSandbox: false,
        orgEdition: 'Enterprise Edition',
      },
      { username: 'bare@example.invalid', instanceUrl: 'https://example.invalid' },
    ],
  },
};

const listOf =
  (document: unknown): OrgListReader =>
  () =>
    Promise.resolve({ stdout: JSON.stringify(document), stderr: '', ended: { exitCode: 0 } });

/**
 * What `sandforge audit --org DEV --left --json` answers of the runs kept in
 * `journal`, run in this process with sf stood in for, and its exit code.
 */
async function audited(journal: string): Promise<CommandRun> {
  const before = process.env.SANDFORGE_JOURNAL_DIR;
  process.env.SANDFORGE_JOURNAL_DIR = journal;
  let stdout = '';
  const written = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string) => {
    stdout += chunk;
    return true;
  }) as never);
  const deps: LeftDeps = {
    organizationIdOf: () => Promise.resolve(ORG),
    sessionOf: () => Promise.reject(new Error('no recount here')),
    sasDirs: () => [join(journal, 'sas')],
    muteLeasesDir: () => join(journal, 'mute-leases'),
  };
  try {
    await auditMain(['node', 'sandforge-audit.ts', '--org', 'DEV', '--left', '--json'], deps);
  } finally {
    written.mockRestore();
    if (before === undefined) delete process.env.SANDFORGE_JOURNAL_DIR;
    else process.env.SANDFORGE_JOURNAL_DIR = before;
  }
  const code = typeof process.exitCode === 'number' ? process.exitCode : 0;
  process.exitCode = undefined;
  return { code, stdout, stderr: '' };
}

/** A day of runs on this machine in DEV: a seed, a sync and a clone whose last removal kept changes. */
async function aDayOfRuns(journal: string): Promise<{ seed: string; sync: string; clone: string }> {
  const target = { targetOrgId: ORG, targetAlias: 'DEV', targetOrganizationId: ORG };
  const seed = runFile(journal, 'seed-runs', 'seed-1', target, [
    ['Contact', [fakeId('003', 1), fakeId('003', 2)]],
  ]);
  const sync = runFile(journal, 'sync-runs', 'sync-1', target, [['Case', [fakeId('500', 1)]]]);
  const clone = await cloneRan(journal, 'clone-1', ORG, [
    ['Account', fakeId('001', 1)],
    ['Contact', fakeId('003', 3)],
  ]);
  await removedFromJournal(journal, clone, [fakeId('001', 1)], {
    status: 'partial',
    keptChanged: 1,
  });
  return { seed, sync, clone };
}

/** A spy for the scripts: the audit answers `audit`, every other script ends on 0. */
function scripts(audit: CommandRun) {
  return vi.fn<CommandRunner>((script: Script): Promise<CommandRun> =>
    Promise.resolve(script === 'sandforge-audit' ? audit : { code: 0, stdout: '{}', stderr: '' }),
  );
}

describe('sandforge-mcp: the tools an agent orients itself by', () => {
  it('lists orgs first and runs_left before run_remove, both read-only', async () => {
    const c = client(scripts({ code: 0, stdout: '', stderr: '' }));
    await c.initialized();

    const listed = await c.request('tools/list');
    const tools = listed.result?.tools as Array<{
      name: string;
      annotations: { readOnlyHint: boolean; destructiveHint?: boolean };
      inputSchema: Record<string, unknown>;
    }>;
    const names = tools.map((tool) => tool.name);

    expect(names[0]).toBe('orgs');
    expect(names.indexOf('runs_left')).toBe(names.indexOf('run_remove') - 1);
    for (const name of ['orgs', 'runs_left']) {
      const tool = tools.find((each) => each.name === name);
      expect(tool?.annotations, name).toEqual({
        title: expect.any(String) as string,
        readOnlyHint: true,
      });
      expect(tool?.inputSchema, name).toMatchObject({
        type: 'object',
        additionalProperties: false,
      });
    }
    expect(TOOLS).toHaveLength(29);
    await c.close();
  });

  it('answers orgs with the aliases of the CLI, what each is and whether this server writes there, never a username', async () => {
    const run = scripts({ code: 0, stdout: '', stderr: '' });
    const c = client(run, {
      listOrgs: listOf(LIST),
      writeOrgs: { kind: 'listed', orgs: ['PROD'], setBy: ['--write-orgs'] },
    });
    await c.initialized();

    const result = await c.call('orgs', {});

    expect(result.isError).toBe(false);
    expect(result.structuredContent.orgs).toEqual([
      expect.objectContaining({ alias: 'DEV', kind: 'sandbox', writes: 'no', allowed: false }),
      expect.objectContaining({ alias: 'PROD', kind: 'production', writes: 'no', allowed: true }),
    ]);
    expect(result.structuredContent.notListed).toBe(1);
    expect(JSON.stringify(result)).not.toMatch(/example\.invalid/);
    expect(textOf(result)).toContain('This server writes to PROD alone');
    // It reads the CLI's list, and runs no script of SandForge's.
    expect(run).not.toHaveBeenCalled();
    await c.close();
  });

  it('gives fifty orgs whole to a server held to one, the org it writes to among them', async () => {
    const fifty = {
      status: 0,
      result: {
        nonScratchOrgs: Array.from({ length: 50 }, (_, at) => ({
          alias: `client-${String(at).padStart(2, '0')}-uat`,
          username: `u${at}@example.invalid`,
          isSandbox: true,
        })),
      },
    };
    const c = client(scripts({ code: 0, stdout: '', stderr: '' }), {
      listOrgs: listOf(fifty),
      writeOrgs: { kind: 'listed', orgs: ['client-29-uat'], setBy: ['--write-orgs'] },
    });
    await c.initialized();

    const result = await c.call('orgs', {});
    const orgs = result.structuredContent.orgs as Array<{ alias: string; allowed: boolean }>;

    // Each org said what the person changes: cut, the list kept some orgs, not
    // always the one the server writes to.
    expect(result.structuredContent.truncated).toBeUndefined();
    expect(orgs).toHaveLength(50);
    expect(orgs.filter((org) => org.allowed).map((org) => org.alias)).toEqual(['client-29-uat']);
    expect(textOf(result)).toContain('  client-29-uat: SandForge writes to it');
    await c.close();
  });

  it('stops reading the orgs as the server stops, its close waiting for no sf', async () => {
    let stoppedAt: number | undefined;
    const listOrgs: OrgListReader = (stopping) =>
      new Promise((resolve) => {
        const end = () => resolve({ stdout: '', stderr: '', ended: { stopped: true } });
        stopping?.addEventListener('abort', () => {
          stoppedAt = Date.now();
          end();
        });
        // A server that never stops it would wait for sf this long.
        setTimeout(end, 5_000);
      });
    const c = client(scripts({ code: 0, stdout: '', stderr: '' }), { listOrgs });
    await c.initialized();

    const answer = c.request('tools/call', { name: 'orgs', arguments: {} });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const closing = Date.now();
    const closed = await Promise.race([
      c.close().then(() => 'closed'),
      new Promise((resolve) => setTimeout(() => resolve('waiting for sf'), 2_000)),
    ]);

    expect(closed).toBe('closed');
    expect(stoppedAt).toBeGreaterThanOrEqual(closing);
    const refused = (await answer).result as unknown as CallResult;
    expect(codeOf(refused)).toBe('ORGS_UNREAD');
  }, 10_000);

  it('refuses orgs any argument, as every tool refuses one it does not read', async () => {
    const c = client(scripts({ code: 0, stdout: '', stderr: '' }), { listOrgs: listOf(LIST) });
    await c.initialized();

    const result = await c.call('orgs', { org: 'DEV' });

    expect(codeOf(result)).toBe('ARGUMENTS');
    await c.close();
  });
});

describe('sandforge-mcp: runs_left, each run with the call that takes it back', () => {
  it('runs the audit of the org with --left --json, and answers exit 1 as something left, not an error', async () => {
    const journal = folder();
    await aDayOfRuns(journal);
    const audit = await audited(journal);
    const run = scripts(audit);
    const c = client(run, { journalDir: journal });
    await c.initialized();

    const result = await c.call('runs_left', { org: 'DEV' });

    expect(audit.code).toBe(1);
    expect(run.mock.calls.map(([script, args]) => [script, [...args]])).toEqual([
      ['sandforge-audit', ['--org', 'DEV', '--left', '--json']],
    ]);
    expect(result.isError).toBe(false);
    expect(textOf(result)).toContain(
      'exit 1: something is left in DEV: each run below, with what deletes or gives back what it left',
    );
    expect(textOf(result)).toContain('Left: 3 run(s), 4 record(s).');
    expect(result.structuredContent.answer).toMatchObject({
      tool: 'sandforge-audit',
      mode: 'left',
    });
    await c.close();
  });

  it("offers for each run the run_remove calls whose lines are the audit's own, and those calls run them", async () => {
    const journal = folder();
    const { seed, sync, clone } = await aDayOfRuns(journal);
    const run = scripts(await audited(journal));
    const c = client(run, { journalDir: journal });
    await c.initialized();

    const result = await c.call('runs_left', { org: 'DEV' });
    const offers = result.structuredContent.takeBack as RunTakeBack[];
    const of = (module: string) => offers.find((offer) => offer.module === module);

    expect(of('seed')?.preview?.arguments).toEqual({
      module: 'seed',
      org: 'DEV',
      run: seed,
      preview: true,
    });
    expect(of('sync')?.preview?.arguments).toEqual({
      module: 'sync',
      org: 'DEV',
      run: sync,
      preview: true,
    });
    expect(of('sync')?.remove?.arguments).toEqual({
      module: 'sync',
      org: 'DEV',
      run: sync,
      confirm: 'DEV',
    });
    expect(of('forge')?.preview?.arguments).toEqual({
      module: 'forge',
      org: 'DEV',
      run: clone,
      preview: true,
      includeChanged: true,
    });

    // Each offer made as it is given: run_remove takes it, and runs the audit's line.
    run.mockClear();
    for (const offer of [
      of('seed')?.preview,
      of('seed')?.remove,
      of('forge')?.preview,
      of('sync')?.preview,
    ]) {
      if (!offer) throw new Error('an offer is missing');
      const made = await c.call(offer.name, offer.arguments);
      expect(made.isError, textOf(made)).toBe(false);
    }
    expect(run.mock.calls.map(([script, args]) => [script, [...args]])).toEqual([
      ['sandforge-seed', ['--remove', seed, '--target', 'DEV', '--preview', '--json']],
      ['sandforge-seed', ['--remove', seed, '--target', 'DEV', '--json']],
      [
        'sandforge-clone',
        ['--remove', clone, '--target', 'DEV', '--preview', '--include-changed', '--json'],
      ],
      ['sandforge-sync', ['--remove', sync, '--target', 'DEV', '--preview', '--json']],
    ]);
    await c.close();
  });

  it('offers no write a server held to other orgs would refuse: the line that says why instead, and the write is refused', async () => {
    const journal = folder();
    const { seed } = await aDayOfRuns(journal);
    const run = scripts(await audited(journal));
    const c = client(run, {
      journalDir: journal,
      writeOrgs: { kind: 'listed', orgs: ['SB'], setBy: ['--write-orgs'] },
    });
    await c.initialized();

    const result = await c.call('runs_left', { org: 'DEV' });
    const offers = result.structuredContent.takeBack as RunTakeBack[];

    for (const offer of offers) expect(offer.remove, offer.module).toBeUndefined();
    expect(offers.find((offer) => offer.module === 'seed')?.barred).toContain(
      'so a write to DEV is refused (ORG_NOT_ALLOWED)',
    );
    expect(textOf(result)).not.toMatch(/confirm "DEV"/);
    // What it would have offered is what the server refuses.
    const refused = await c.call('run_remove', {
      module: 'seed',
      org: 'DEV',
      run: seed,
      confirm: 'DEV',
    });
    expect(codeOf(refused)).toBe('ORG_NOT_ALLOWED');
    await c.close();
  });

  it('refuses an Organization Id, which no removal runs in, before the audit runs', async () => {
    const run = scripts({ code: 0, stdout: '', stderr: '' });
    const c = client(run);
    await c.initialized();

    const result = await c.call('runs_left', { org: ORG });

    expect(codeOf(result)).toBe('ARGUMENTS');
    expect(textOf(result)).toContain('name the org by its sf CLI alias, as orgs lists them');
    expect(run).not.toHaveBeenCalled();
    await c.close();
  });

  it("answers the audit's own refusal as any tool does, an error with its code", async () => {
    const refusal = {
      tool: 'sandforge-audit',
      exitCode: 2,
      refused: { code: 'USAGE', message: 'a bad line' },
    };
    const c = client(scripts({ code: 2, stdout: JSON.stringify(refusal), stderr: 'a bad line\n' }));
    await c.initialized();

    const result = await c.call('runs_left', { org: 'DEV' });

    expect(result.isError).toBe(true);
    expect(result.structuredContent.refused).toEqual({ code: 'USAGE', message: 'a bad line' });
    expect(result.structuredContent.takeBack).toBeUndefined();
    await c.close();
  });
});

describe.skipIf(process.platform === 'win32')(
  'sandforge-mcp: orgs and runs_left in a server of its own, a fake sf on its PATH',
  () => {
    it('reads the CLI through the sf it finds, and runs the audit script itself', async () => {
      const home = folder();
      const bin = join(home, 'bin');
      const journal = join(home, 'journal');
      mkdirSync(bin);
      runFile(journal, 'seed-runs', 'seed-1', { targetOrgId: 'DEV' }, [
        ['Contact', [fakeId('003', 1)]],
      ]);
      // The list for org list; for any other line, an alias it does not know.
      writeFileSync(
        join(bin, 'sf'),
        '#!/bin/sh\n' +
          'if [ "$1 $2" = "org list" ]; then\n' +
          `  printf '%s\\n' '${JSON.stringify(LIST)}'\n` +
          '  exit 0\n' +
          'fi\n' +
          `printf '%s\\n' '{"status":1,"name":"NamedOrgNotFoundError","message":"No authorization information found for DEV."}'\n` +
          'exit 1\n',
      );
      chmodSync(join(bin, 'sf'), 0o755);
      const tsx = createRequire(join(__dirname, 'sandforge-mcp.ts')).resolve('tsx/cli');
      const inherited = Object.fromEntries(
        Object.entries(process.env).filter(
          ([name]) =>
            name.toUpperCase() !== 'PATH' &&
            name !== READ_ONLY_VARIABLE &&
            name !== WRITE_ORGS_VARIABLE,
        ),
      );
      const server = spawn(process.execPath, [tsx, join(__dirname, 'sandforge-mcp.ts')], {
        env: {
          ...inherited,
          PATH: bin,
          HOME: home,
          USERPROFILE: home,
          SANDFORGE_JOURNAL_DIR: journal,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stderr = '';
      server.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      const answers = new Map<number, Message>();
      const waiting = new Map<number, () => void>();
      createInterface({ input: server.stdout }).on('line', (text) => {
        const message = JSON.parse(text) as Message;
        if (typeof message.id === 'number') {
          answers.set(message.id, message);
          waiting.get(message.id)?.();
        }
      });
      const exited = new Promise<number | null>((resolve) => server.on('close', resolve));
      const messages = [
        {
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'test', version: '0' },
          },
        },
        { method: 'tools/call', params: { name: 'orgs', arguments: {} } },
        { method: 'tools/call', params: { name: 'runs_left', arguments: { org: 'DEV' } } },
      ];
      for (const [i, { method, params }] of messages.entries()) {
        const answered = new Promise<void>((resolve) => waiting.set(i + 1, resolve));
        server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: i + 1, method, params })}\n`);
        await Promise.race([answered, exited]);
      }
      server.stdin.end();
      expect(await exited, stderr).toBe(0);

      const orgs = answers.get(2)?.result as unknown as CallResult;
      const left = answers.get(3)?.result as unknown as CallResult;
      expect((orgs.structuredContent.orgs as Array<{ alias: string }>).map((o) => o.alias)).toEqual(
        ['DEV', 'PROD'],
      );
      expect(JSON.stringify(orgs)).not.toMatch(/example\.invalid/);
      expect(left.isError, textOf(left)).toBe(false);
      expect(textOf(left)).toContain('sf could not give the Organization Id of DEV');
      expect((left.structuredContent.takeBack as RunTakeBack[])[0]?.preview?.arguments).toEqual({
        module: 'seed',
        org: 'DEV',
        run: join(journal, 'seed-runs', 'seed-1.ndjson'),
        preview: true,
      });
    }, 120_000);
  },
);
