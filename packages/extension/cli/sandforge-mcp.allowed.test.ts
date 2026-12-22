import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { keepClonePlan } from './mcpClonePlans.js';
import { REQUIRES_USER_INTERACTION, UNATTENDED_VARIABLE } from './mcpPersonApproves.js';
import {
  READ_ONLY_VARIABLE,
  WRITE_ORGS_VARIABLE,
  writeOrgsInstructions,
  type WriteOrgs,
} from './mcpWriteOrgs.js';
import {
  HANDSHAKE_VERSIONS,
  INSTRUCTIONS,
  PROTOCOL_VERSION,
  TOOLS,
  serve,
  type CommandRun,
  type CommandRunner,
  type Script,
} from './sandforge-mcp.js';

/*
 * The orgs the MCP server may write to, as the person who starts it sets
 * them: every call that writes to another org refused before its script
 * runs, whatever confirm says, and every dry run, preview and plan run as
 * before. The scripts are stood in for by a spy, so a refusal is read as the
 * spy never called; the last tests start the server for real, in a process of
 * its own, with its line and its environment.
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

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function journal(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-allowed-'));
  dirs.push(dir);
  return dir;
}

/** A spy for the scripts: what each call ran; each ends on 0 with an empty answer. */
function scripts() {
  const run = vi.fn<CommandRunner>(
    (_script: Script, _args: readonly string[]): Promise<CommandRun> =>
      Promise.resolve({ code: 0, stdout: '{}', stderr: '' }),
  );
  return run;
}

/** A client of a server started with `writeOrgs`, over the spy `run`. */
function client(run: CommandRunner, writeOrgs: WriteOrgs | undefined, journalDir = journal()) {
  const input = new PassThrough();
  const received: Message[] = [];
  const waiting: Array<{ id: unknown; resolve: (m: Message) => void }> = [];
  const serving = serve({
    input,
    send: (line) => {
      const message = JSON.parse(line) as Message;
      received.push(message);
      for (const waiter of waiting.splice(0)) {
        if (waiter.id === message.id) waiter.resolve(message);
        else waiting.push(waiter);
      }
    },
    runCommand: run,
    log: () => undefined,
    journalDir,
    ...(writeOrgs !== undefined ? { writeOrgs } : {}),
  });
  let next = 1;
  const request = (method: string, params?: unknown): Promise<Message> => {
    const id = next++;
    return new Promise((resolve) => {
      waiting.push({ id, resolve });
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  };
  const initialized = async (): Promise<Message> => {
    const answer = await request('initialize', {
      protocolVersion: HANDSHAKE_VERSIONS[0],
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    return answer;
  };
  const call = async (name: string, args: Record<string, unknown>): Promise<CallResult> => {
    const answer = await request('tools/call', { name, arguments: args });
    expect(answer.error, JSON.stringify(answer.error)).toBeUndefined();
    return answer.result as unknown as CallResult;
  };
  return {
    request,
    initialized,
    call,
    close: async () => {
      input.end();
      await serving.done;
    },
  };
}

/** A plan of a clone of the whole org of SRC into `target`, kept as clone_org_plan keeps one. */
async function planInto(journalDir: string, target: string): Promise<string> {
  const receipt = await keepClonePlan(journalDir, {
    source: 'SRC',
    target,
    dryRunArgs: ['--source', 'SRC', '--target', target, '--depth', 'all', '--dry-run', '--json'],
    planned: { mode: 'whole', totalRows: 10 },
    accepted: [],
  });
  return receipt.id;
}

/** Every call that writes to an org, confirmed, by the org it writes to. */
function writes(plan: string): Array<{ tool: string; org: string; args: Record<string, unknown> }> {
  return [
    {
      tool: 'seed_run',
      org: 'DEV',
      args: { org: 'DEV', template: 'prebuilt-crm-starter', dryRun: false },
    },
    {
      tool: 'clone_record',
      org: 'SB',
      args: { source: 'SRC', target: 'SB', recordId: '001000000000001AAA', dryRun: false },
    },
    {
      tool: 'clone_records',
      org: 'SB',
      args: { source: 'SRC', target: 'SB', object: 'Account', limit: 5, dryRun: false },
    },
    { tool: 'clone_org', org: 'SB', args: { plan } },
    { tool: 'run_remove', org: 'DEV', args: { module: 'seed', org: 'DEV', run: 'run.ndjson' } },
    { tool: 'checkpoint_rewind', org: 'DEV', args: { org: 'DEV', checkpoint: 'baseline' } },
    { tool: 'checkpoint_undo', org: 'DEV', args: { org: 'DEV', checkpoint: 'baseline' } },
    { tool: 'checkpoint_delete', org: 'DEV', args: { org: 'DEV', checkpoint: 'baseline' } },
    {
      tool: 'checkpoint_replay',
      org: 'SB',
      args: { checkpoint: 'ck-20261101-110000-c3d4', target: 'SB', dryRun: false, maxRecords: 12 },
    },
    {
      tool: 'checkpoint_replay_remove',
      org: 'SB',
      args: { checkpoint: 'ck-20261101-110000-c3d4', target: 'SB' },
    },
    { tool: 'empty_run', org: 'DEV', args: { org: 'DEV', objects: ['Contact'] } },
    { tool: 'empty_undo', org: 'DEV', args: { org: 'DEV', run: 'em-20261113-101500-ab12' } },
    { tool: 'env_apply', org: 'SB', args: { file: 'sandforge.yaml', org: 'SB' } },
    {
      tool: 'env_destroy',
      org: 'SB',
      args: { file: 'sandforge.yaml', org: 'SB', includeChanged: true },
    },
  ];
}

/** Calls that write to no org: a dry run, a preview, a plan, a read, of DEV and SB. */
const READS: Array<{ tool: string; args: Record<string, unknown> }> = [
  { tool: 'seed_run', args: { org: 'DEV', template: 'prebuilt-crm-starter', dryRun: true } },
  {
    tool: 'clone_record',
    args: { source: 'SRC', target: 'SB', recordId: '001000000000001AAA', dryRun: true },
  },
  {
    tool: 'clone_records',
    args: { source: 'SRC', target: 'SB', object: 'Account', limit: 5, dryRun: true },
  },
  { tool: 'clone_org_plan', args: { source: 'SRC', target: 'SB' } },
  {
    tool: 'run_remove',
    args: { module: 'seed', org: 'DEV', run: 'run.ndjson', preview: true },
  },
  { tool: 'checkpoint_preview', args: { org: 'DEV' } },
  { tool: 'checkpoint_take', args: { org: 'DEV' } },
  { tool: 'checkpoint_list', args: { org: 'DEV' } },
  {
    tool: 'checkpoint_replay',
    args: { checkpoint: 'ck-20261101-110000-c3d4', target: 'SB', dryRun: true },
  },
  {
    tool: 'checkpoint_replay_remove',
    args: { checkpoint: 'ck-20261101-110000-c3d4', target: 'SB', preview: true },
  },
  { tool: 'empty_preview', args: { org: 'DEV', objects: ['Contact'] } },
  { tool: 'env_plan', args: { file: 'sandforge.yaml', org: 'SB' } },
  { tool: 'env_audit', args: { file: 'sandforge.yaml', org: 'SB' } },
  { tool: 'dataops_verify', args: { org: 'SB', backup: 'bk-1' } },
];

/**
 * A refusal gives where to read first word for word, as the tool declares
 * it: put in capitals, "env_plan" became "Env_plan", a tool the server does
 * not know. It claims nothing of that read: "empty_run's answer …, and still
 * runs" was false of a read-only server.
 */
function expectReadFirstAsDeclared(tool: string, text: string): void {
  const readFirst = TOOLS.find((each) => each.definition.name === tool)?.readFirst;
  if (readFirst !== undefined) expect(text, tool).toContain(`Before it, ${readFirst}. `);
  expect(text, tool).not.toContain('and still runs');
  for (const { definition } of TOOLS) {
    const capitalized = `${definition.name.charAt(0).toUpperCase()}${definition.name.slice(1)}`;
    expect(text, tool).not.toContain(capitalized);
  }
}

const SCRATCH_ONLY: WriteOrgs = { kind: 'listed', orgs: ['SCRATCH'], setBy: ['--write-orgs'] };

describe('sandforge-mcp: the orgs it may write to', () => {
  it('holds every tool that writes to an org, as the server declares them', () => {
    // A tool made to write without being added here would be let through untested.
    const source = readFileSync(join(__dirname, 'sandforge-mcp.ts'), 'utf8').replace(/\r\n/g, '\n');
    const declared = source
      .split(/\n {2}tool\(\{\n/)
      .slice(1)
      .filter((block) => /^\s+writesTo: /m.test(block))
      .map((block) => /^\s+name: '([a-z_]+)',/m.exec(block)?.[1]);

    expect(declared.length).toBeGreaterThan(10);
    expect(new Set(writes('co').map((w) => w.tool))).toEqual(new Set(declared));
  });

  it('refuses every write to an org it does not list, confirmed or not, and runs no script', async () => {
    const run = scripts();
    const dir = journal();
    const c = client(run, SCRATCH_ONLY, dir);
    await c.initialized();

    for (const { tool, org, args } of writes(await planInto(dir, 'SB'))) {
      for (const confirm of [org, undefined]) {
        const result = await c.call(tool, confirm === undefined ? args : { ...args, confirm });

        expect(result.isError, tool).toBe(true);
        expect(codeOf(result), `${tool}: ${textOf(result)}`).toBe('ORG_NOT_ALLOWED');
        expect(textOf(result)).toContain(`${tool} writes to ${org}: it `);
        expect(textOf(result)).toContain('This server writes to SCRATCH alone');
        expect(textOf(result)).toContain(`To write to ${org}, the person using you adds it to`);
        expect(textOf(result)).toContain('Refused: nothing was read or written.');
        expectReadFirstAsDeclared(tool, textOf(result));
      }
    }
    expect(run).not.toHaveBeenCalled();
    await c.close();
  });

  it('refuses every write of a read-only server, confirmed, and runs no script', async () => {
    const run = scripts();
    const dir = journal();
    const c = client(run, { kind: 'none', setBy: [READ_ONLY_VARIABLE], why: 'readOnly' }, dir);
    await c.initialized();

    for (const { tool, org, args } of writes(await planInto(dir, 'SB'))) {
      const result = await c.call(tool, { ...args, confirm: org });

      expect(codeOf(result), `${tool}: ${textOf(result)}`).toBe('READ_ONLY');
      expect(textOf(result)).toContain(
        `This server writes to no org, as ${READ_ONLY_VARIABLE} in its environment sets it`,
      );
      expectReadFirstAsDeclared(tool, textOf(result));
    }
    expect(run).not.toHaveBeenCalled();
    await c.close();
  });

  it('runs each write to an org it lists, once confirmed, as a server set nowhere does', async () => {
    const run = scripts();
    const dir = journal();
    const c = client(run, { kind: 'listed', orgs: ['DEV', 'SB'], setBy: ['--write-orgs'] }, dir);
    await c.initialized();

    for (const { tool, org, args } of writes(await planInto(dir, 'SB'))) {
      const before = run.mock.calls.length;
      const result = await c.call(tool, { ...args, confirm: org });

      expect(codeOf(result), `${tool}: ${textOf(result)}`).toBeUndefined();
      expect(run.mock.calls.length, tool).toBeGreaterThan(before);
    }
    await c.close();
  });

  it('runs every dry run, preview, plan and read of any org, read-only or listed', async () => {
    for (const writeOrgs of [
      SCRATCH_ONLY,
      { kind: 'none', setBy: ['--read-only'], why: 'readOnly' } as const,
    ]) {
      const run = scripts();
      const c = client(run, writeOrgs);
      await c.initialized();

      for (const { tool, args } of READS) {
        const before = run.mock.calls.length;
        const result = await c.call(tool, args);

        expect(codeOf(result), `${tool}: ${textOf(result)}`).not.toBe('ORG_NOT_ALLOWED');
        expect(codeOf(result), tool).not.toBe('READ_ONLY');
        expect(run.mock.calls.length, `${tool} ran its script`).toBeGreaterThan(before);
      }
      await c.close();
    }
  });

  it('refuses a write to an org it does not list before asking for confirm, and asks it of one it lists', async () => {
    const run = scripts();
    const c = client(run, { kind: 'listed', orgs: ['DEV'], setBy: ['--write-orgs'] });
    await c.initialized();

    const elsewhere = await c.call('empty_run', { org: 'UAT', objects: ['Contact'] });
    const listed = await c.call('empty_run', { org: 'DEV', objects: ['Contact'] });

    expect(codeOf(elsewhere)).toBe('ORG_NOT_ALLOWED');
    expect(codeOf(listed)).toBe('CONFIRM');
    expect(run).not.toHaveBeenCalled();
    await c.close();
  });

  it('tells the model the orgs it may write to in its instructions, and nothing new when set nowhere', async () => {
    const meta = {
      _meta: {
        'io.modelcontextprotocol/protocolVersion': PROTOCOL_VERSION,
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    };
    const writeOrgs: WriteOrgs = {
      kind: 'listed',
      orgs: ['DEV', 'SB'],
      setBy: [WRITE_ORGS_VARIABLE],
    };
    const listed = client(scripts(), writeOrgs);
    const plain = client(scripts(), undefined);

    const initialized = await listed.initialized();
    const discovered = await listed.request('server/discover', meta);
    const before = await plain.initialized();

    expect(initialized.result?.instructions).toBe(INSTRUCTIONS + writeOrgsInstructions(writeOrgs));
    expect(initialized.result?.instructions).toContain('This server writes to DEV and SB alone');
    expect(discovered.result?.instructions).toBe(initialized.result?.instructions);
    expect(before.result?.instructions).toBe(INSTRUCTIONS);
    await listed.close();
    await plain.close();
  });

  it('marks its discovery private and stale at once when its instructions name the orgs of this start', async () => {
    // A "public" result may be served by any cache to any user, an hour long:
    // the instructions of another start, or another person's aliases, would
    // reach the model. The tool list is the same for every start, and stays so.
    const meta = {
      _meta: {
        'io.modelcontextprotocol/protocolVersion': PROTOCOL_VERSION,
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    };
    for (const writeOrgs of [
      SCRATCH_ONLY,
      { kind: 'none', setBy: ['--read-only'], why: 'readOnly' } as const,
    ]) {
      const c = client(scripts(), writeOrgs);
      const discovered = await c.request('server/discover', meta);
      const listed = await c.request('tools/list', meta);

      expect(discovered.result, writeOrgs.kind).toMatchObject({ cacheScope: 'private', ttlMs: 0 });
      expect(listed.result, writeOrgs.kind).toMatchObject({ cacheScope: 'public' });
      expect(listed.result?.ttlMs, writeOrgs.kind).toBeGreaterThan(0);
      await c.close();
    }
    const plain = client(scripts(), undefined);
    const discovered = await plain.request('server/discover', meta);
    expect(discovered.result).toMatchObject({ cacheScope: 'public' });
    expect(discovered.result?.ttlMs).toBeGreaterThan(0);
    await plain.close();
  });
});

describe('sandforge-mcp: an answer that offers a write it may not make', () => {
  /** The clone's dry run of the whole org of SRC into `target`, and a replay's of four records. */
  function dryRuns(target: string) {
    return vi.fn<CommandRunner>((script: Script, args: readonly string[]) =>
      Promise.resolve({
        code: 0,
        stderr: '',
        stdout: JSON.stringify(
          script === 'sandforge-clone' && args.includes('--dry-run')
            ? {
                tool: 'sandforge-clone',
                version: 1,
                source: 'SRC',
                target,
                dryRun: true,
                anonymize: true,
                writePlan: { totalRows: 3, storageBytes: 1_024, objects: [] },
                wholeOrg: {
                  wouldInsert: [{ objectApiName: 'Account', rows: 3, jobs: 0, byRest: 3 }],
                  totalRows: 3,
                  question: `Write 3 record(s) of 1 object(s) of SRC into ${target}?`,
                },
              }
            : { plan: { perObject: [{ objectApiName: 'Account', toInsert: 4 }] } },
        ),
      }),
    );
  }

  it("says a plan's write is refused in place of the clone_org call that writes it, when its target is not listed", async () => {
    const barred = client(dryRuns('SB'), SCRATCH_ONLY);
    const allowed = client(dryRuns('SB'), {
      kind: 'listed',
      orgs: ['SB'],
      setBy: ['--write-orgs'],
    });

    await barred.initialized();
    await allowed.initialized();

    const refusedPlan = await barred.call('clone_org_plan', { source: 'SRC', target: 'SB' });
    const keptPlan = await allowed.call('clone_org_plan', { source: 'SRC', target: 'SB' });

    expect(refusedPlan.structuredContent.plan, textOf(refusedPlan)).toBeDefined();
    expect(textOf(refusedPlan)).not.toContain('and confirm "SB" writes it');
    expect(textOf(refusedPlan)).toContain(
      'This server writes to SCRATCH alone, as --write-orgs on its line sets it, so a write to ' +
        'SB is refused (ORG_NOT_ALLOWED), confirm or not.',
    );
    expect(textOf(keptPlan)).toContain('and confirm "SB" writes it and nothing else');
    await barred.close();
    await allowed.close();
  });

  it("says a replay's write is refused in place of its dryRun: false call, when its target is not listed", async () => {
    const args = { checkpoint: 'ck-20261101-110000-c3d4', target: 'SB', dryRun: true };
    const barred = client(dryRuns('SB'), { kind: 'none', setBy: ['--read-only'], why: 'readOnly' });
    const allowed = client(dryRuns('SB'), undefined);

    await barred.initialized();
    await allowed.initialized();

    const refusedReplay = await barred.call('checkpoint_replay', args);
    const offered = await allowed.call('checkpoint_replay', args);

    expect(textOf(refusedReplay)).not.toContain('confirm "SB" creates them');
    expect(textOf(refusedReplay)).toContain(
      'This server writes to no org, as --read-only on its line sets it, so a write to SB is ' +
        'refused (READ_ONLY), confirm or not.',
    );
    expect(textOf(offered)).toContain('dryRun: false, maxRecords: 4 and confirm "SB" creates them');
    await barred.close();
    await allowed.close();
  });

  it('refuses the resume of a plan into an org it does not list as a write there, not as a plan with nothing to resume', async () => {
    const dir = journal();
    const plan = await planInto(dir, 'SB');
    const run = scripts();
    const barred = client(run, SCRATCH_ONLY, dir);
    const allowed = client(run, { kind: 'listed', orgs: ['SB'], setBy: ['--write-orgs'] }, dir);

    await barred.initialized();
    await allowed.initialized();

    const resumed = await barred.call('clone_org', { plan, resume: true, confirm: 'SB' });
    const nothing = await allowed.call('clone_org', { plan, resume: true, confirm: 'SB' });

    expect(codeOf(resumed), textOf(resumed)).toBe('ORG_NOT_ALLOWED');
    expect(textOf(resumed)).not.toContain('resume: true and confirm');
    expect(codeOf(nothing)).toBe('NOTHING_TO_RESUME');
    expect(run).not.toHaveBeenCalled();
    await barred.close();
    await allowed.close();
  });
});

describe('sandforge-mcp: the orgs it may write to, set where the client starts it', () => {
  /** The server, started for real with `line` and `env`, sent `messages`; what it answered once its input closed. */
  async function started(
    line: readonly string[],
    env: NodeJS.ProcessEnv,
    messages: ReadonlyArray<{ method: string; params: unknown }>,
  ): Promise<{ code: number | null; answers: Message[]; stdout: string; stderr: string }> {
    const home = journal();
    const tsx = createRequire(join(__dirname, 'sandforge-mcp.ts')).resolve('tsx/cli');
    // A PATH of an empty folder: the scripts are started by Node's own path,
    // and `sf` is found nowhere. Were a write let through, its script would
    // stop at its first call to sf, never reaching an org.
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) =>
          name.toUpperCase() !== 'PATH' &&
          name !== READ_ONLY_VARIABLE &&
          name !== WRITE_ORGS_VARIABLE &&
          name !== UNATTENDED_VARIABLE,
      ),
    );
    const server = spawn(process.execPath, [tsx, join(__dirname, 'sandforge-mcp.ts'), ...line], {
      env: {
        ...inherited,
        PATH: mkdtempSync(join(home, 'no-sf-')),
        HOME: home,
        USERPROFILE: home,
        SANDFORGE_JOURNAL_DIR: join(home, 'journal'),
        ...env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const answers: Message[] = [];
    const waiting = new Map<number, () => void>();
    createInterface({ input: server.stdout }).on('line', (text) => {
      stdout += `${text}\n`;
      const message = JSON.parse(text) as Message;
      answers.push(message);
      if (typeof message.id === 'number') waiting.get(message.id)?.();
    });
    server.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const exited = new Promise<number | null>((resolve) => server.on('close', resolve));
    // Each message once the one before is answered, as a client sends them.
    for (const [i, { method, params }] of messages.entries()) {
      const answered = new Promise<void>((resolve) => waiting.set(i + 1, resolve));
      server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: i + 1, method, params })}\n`);
      await Promise.race([answered, exited]);
    }
    server.stdin.end();
    return { code: await exited, answers, stdout, stderr };
  }

  const INITIALIZE = {
    method: 'initialize',
    params: {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    },
  };

  it('takes the read-only variable over --write-orgs, refusing a write to an org the line lists, and says so on stderr', async () => {
    const { code, answers, stdout, stderr } = await started(
      ['--write-orgs', 'SB'],
      { [READ_ONLY_VARIABLE]: '1' },
      [
        INITIALIZE,
        {
          method: 'tools/call',
          params: {
            name: 'seed_run',
            arguments: {
              org: 'SB',
              template: 'prebuilt-crm-starter',
              dryRun: false,
              confirm: 'SB',
            },
          },
        },
      ],
    );

    expect(code, stderr).toBe(0);
    expect(answers[0]?.result?.instructions).toContain(' This server writes to no org');
    expect(answers[1]?.result).toMatchObject({
      isError: true,
      structuredContent: { refusal: { code: 'READ_ONLY' } },
    });
    expect(stderr).toContain(
      `sandforge mcp: writes to no org (${READ_ONLY_VARIABLE} in its environment)`,
    );
    expect(stderr).toContain(
      'sandforge mcp: --write-orgs on its line is not applied: read-only wins over any list of orgs',
    );
    // What it retained is said on stderr alone: stdout holds the two answers.
    expect(stdout.trim().split('\n')).toHaveLength(2);
  }, 60_000);

  it('writes to the orgs both its line and its environment name', async () => {
    const { code, answers, stderr } = await started(
      ['--write-orgs', 'SB,DEV'],
      { [WRITE_ORGS_VARIABLE]: 'SB, SCRATCH' },
      [
        INITIALIZE,
        {
          method: 'tools/call',
          params: {
            name: 'empty_run',
            arguments: { org: 'DEV', objects: ['Contact'], confirm: 'DEV' },
          },
        },
      ],
    );

    expect(code, stderr).toBe(0);
    const refusal = answers[1]?.result?.structuredContent as {
      refusal?: { code: string; message: string };
    };
    expect(refusal.refusal?.code).toBe('ORG_NOT_ALLOWED');
    expect(refusal.refusal?.message).toContain(
      `This server writes to SB alone, as --write-orgs on its line and ${WRITE_ORGS_VARIABLE} in ` +
        'its environment set it, the orgs both name',
    );
    expect(stderr).toContain(
      `sandforge mcp: writes to SB alone (--write-orgs on its line and ${WRITE_ORGS_VARIABLE} in ` +
        'its environment, the orgs both name)',
    );
  }, 60_000);

  it('writes to no org with --read-only, a list on the same line not applied', async () => {
    const { code, answers, stderr } = await started(['--read-only', '--write-orgs', 'DEV'], {}, [
      INITIALIZE,
      {
        method: 'tools/call',
        params: {
          name: 'checkpoint_rewind',
          arguments: { org: 'DEV', checkpoint: 'baseline', confirm: 'DEV' },
        },
      },
    ]);

    expect(code, stderr).toBe(0);
    expect(answers[0]?.result?.instructions).toContain(' This server writes to no org');
    expect(answers[1]?.result).toMatchObject({
      structuredContent: { refusal: { code: 'READ_ONLY' } },
    });
    expect(stderr).toContain('sandforge mcp: writes to no org (--read-only on its line)');
    expect(stderr).toContain('sandforge mcp: --write-orgs on its line is not applied');
  }, 60_000);

  it('marks no tool for the person to approve with --unattended, and says so on stderr', async () => {
    const list = { method: 'tools/list', params: {} };
    const plain = await started([], {}, [INITIALIZE, list]);
    const unattended = await started(['--unattended', '--write-orgs', 'DEV'], {}, [
      INITIALIZE,
      list,
    ]);
    const marked = (answer: Message | undefined) =>
      (answer?.result?.tools as Array<{ name: string; _meta?: Record<string, unknown> }>)
        .filter((tool) => tool._meta?.[REQUIRES_USER_INTERACTION] === true)
        .map((tool) => tool.name);

    expect(plain.code, plain.stderr).toBe(0);
    expect(marked(plain.answers[1])).toContain('empty_run');
    expect(plain.stderr).toContain('ask the person on every call');
    expect(unattended.code, unattended.stderr).toBe(0);
    expect(marked(unattended.answers[1])).toEqual([]);
    expect(unattended.stderr).toContain(
      'sandforge mcp: writes to DEV alone (--write-orgs on its line)',
    );
    expect(unattended.stderr).toContain(
      'sandforge mcp: unattended (--unattended on its line): no tool asks the person',
    );
  }, 60_000);

  it('does not start on a list that names no org, or a read-only variable it cannot read, saying why on stderr alone', async () => {
    const empty = await started([], { [WRITE_ORGS_VARIABLE]: ' , ' }, [INITIALIZE]);
    const unread = await started(['--read-only'], { [READ_ONLY_VARIABLE]: 'yes' }, [INITIALIZE]);

    expect(empty.code).toBe(2);
    expect(empty.stdout).toBe('');
    expect(empty.stderr).toContain(`${WRITE_ORGS_VARIABLE} names no org`);
    expect(empty.stderr).toContain('Run with --help.');
    expect(unread.code).toBe(2);
    expect(unread.stdout).toBe('');
    expect(unread.stderr).toContain(`${READ_ONLY_VARIABLE} is "yes"`);
    const unattended = await started([], { [UNATTENDED_VARIABLE]: 'yes' }, [INITIALIZE]);
    expect(unattended.code).toBe(2);
    expect(unattended.stdout).toBe('');
    expect(unattended.stderr).toContain(`${UNATTENDED_VARIABLE} is "yes"`);
  }, 60_000);
});
