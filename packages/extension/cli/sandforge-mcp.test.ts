import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_SCENARIO_PACKS, PREBUILT_SEED_TEMPLATES } from '@sandforge/shared';

import { archiveKeyText } from '../src/modules/checkpoint/checkpointArchive.js';
import { stagingRefusal } from '../src/modules/checkpoint/stagingQuestion.js';
import { undoPredatesRefusal } from '../src/modules/checkpoint/undoPredates.js';
import { removalAutomationRefusal } from '../src/modules/forge/ForgeRunGate.js';
import { nodeSyncRunCreations } from '../src/modules/sync/SyncRunCreations.js';
import type { ClonePlanReceipt } from './mcpClonePlans.js';
import { refusedLine } from './runRefused.js';
import { failureAnswer } from './jsonFailure.js';
import { rootsMaxTotalRefusal, rootsStorageRefusal, sweepOptionWords } from './sandforge-clone.js';
import {
  main as envMain,
  parseArgs as envParseArgs,
  type CliArgs as EnvCliArgs,
} from './sandforge-env.js';
import { RELAYED_BY_VARIABLE } from './scriptRunner.js';
import { runInProcess } from './testing/envWorld.js';
import { undeletableRefusal } from './undeletableAnswer.js';
import { anonymizationWords, briefWords, replayMaskingWords } from './anonymizationWords.js';
import { parseReplay } from './checkpointReplay.js';
import { commandOf } from './invocation.js';
import { STRUCTURED_BUDGET, TEXT_BUDGET } from './mcpAnswerDigest.js';
import { rewindAsksLines } from './rewindAsks.js';

import {
  ERROR,
  HANDSHAKE_VERSIONS,
  INSTRUCTIONS,
  PROTOCOL_VERSION,
  TOOLS,
  claimStdout,
  cloneOrgPlanLine,
  commandText,
  exitWords,
  main,
  planLines,
  resultOf,
  planSummaryOf,
  serve,
  toolRunner,
  type CommandRun,
  type CommandRunner,
  type Script,
} from './sandforge-mcp.js';

/*
 * The MCP server driven as a client drives it: messages written to its input
 * one a line, its answers read off what it sends. The scripts it runs are
 * stood in for here, so what each call would run is read without an org; the
 * last test runs the server and a script for real, over the pipes of a
 * process of its own.
 */

type Message = Record<string, unknown> & {
  id?: string | number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string; data?: unknown };
};

/** A tool call's result, as these tests read it. */
interface CallResult {
  content: Array<{ type: string; text: string }>;
  structuredContent: Record<string, unknown>;
  isError: boolean;
}

/** The meta of a request of the revision this server follows. */
const PER_REQUEST = {
  _meta: {
    'io.modelcontextprotocol/protocolVersion': PROTOCOL_VERSION,
    'io.modelcontextprotocol/clientCapabilities': {},
  },
};

/** A stand-in for the scripts: what each call ran, and what it answers. */
function scripts(
  answer: (script: Script, args: readonly string[]) => Partial<CommandRun> = () => ({}),
) {
  const ran: Array<{ script: Script; args: string[] }> = [];
  const run: CommandRunner = (script, args) => {
    ran.push({ script, args: [...args] });
    return Promise.resolve({ code: 0, stdout: '', stderr: '', ...answer(script, args) });
  };
  return { ran, run };
}

/**
 * A client of a server it stands up, with the scripts it is given, and the
 * journal folder its plans and runs are kept in when a test runs a tool that keeps one, and how
 * long a call holds its script before it hands its run back.
 */
function client(
  runCommand: CommandRunner = scripts().run,
  options: { journalDir?: string; holdMs?: number; log?: (line: string) => void } = {},
) {
  const input = new PassThrough();
  const lines: string[] = [];
  const received: Message[] = [];
  const waiting: Array<{ until: (message: Message) => boolean; resolve: (m: Message) => void }> =
    [];
  const serving = serve({
    input,
    send: (line) => {
      lines.push(line);
      const message = JSON.parse(line) as Message;
      received.push(message);
      for (const waiter of waiting.splice(0)) {
        if (waiter.until(message)) waiter.resolve(message);
        else waiting.push(waiter);
      }
    },
    runCommand,
    log: options.log ?? (() => undefined),
    ...(options.journalDir !== undefined ? { journalDir: options.journalDir } : {}),
    ...(options.holdMs !== undefined ? { holdMs: options.holdMs } : {}),
  });
  let next = 1;
  const nextMessage = (until: (message: Message) => boolean): Promise<Message> =>
    new Promise((resolve) => {
      const already = received.find(until);
      if (already) resolve(already);
      else waiting.push({ until, resolve });
    });
  const request = (method: string, params?: unknown, id: string | number = next++) => {
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) })}\n`,
    );
    return nextMessage((message) => message.id === id);
  };
  const initialized = async (version = HANDSHAKE_VERSIONS[0]) => {
    await request('initialize', {
      protocolVersion: version,
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  };
  const call = async (name: string, args: Record<string, unknown>): Promise<CallResult> => {
    const answer = await request('tools/call', { name, arguments: args });
    expect(answer.error, JSON.stringify(answer.error)).toBeUndefined();
    return answer.result as unknown as CallResult;
  };
  return {
    input,
    lines,
    received,
    serving,
    request,
    nextMessage,
    initialized,
    call,
    write: (line: string) => input.write(`${line}\n`),
    close: async () => {
      input.end();
      await serving.done;
    },
  };
}

/** The text of a call's result: the lines the script said, and what the server added. */
const textOf = (result: CallResult): string => result.content[0]?.text ?? '';

describe('sandforge-mcp: its help and how its process ends', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists the codes its process ends with, and those of the scripts its answers carry, a bad line ending 2 as it says', async () => {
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
    const exits: number[] = [];
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      exits.push(Number(code));
      throw new Error(`exit ${String(code)}`);
    });

    await main(['node', 'sandforge-mcp.ts', '--help']);
    expect(out).toContain(
      'Exit codes:\n  0              --help; or the client closed stdin, or went away, and the ' +
        'server ended\n  1              an error stopped the server, said on stderr\n  2   ',
    );
    expect(out).toContain('  129, 130, 143  a SIGHUP, a Ctrl-C or a SIGTERM stopped it');
    expect(out).toContain('3 partial, records left behind, refused or not checked; 4 unstable');
    expect(exits).toEqual([]);

    // A flag it does not read, and a list that names no org: 2, nothing served.
    for (const line of [
      ['--wirte-orgs', 'SB'],
      ['--write-orgs', ','],
    ]) {
      await expect(main(['node', 'sandforge-mcp.ts', ...line])).rejects.toThrow('exit 2');
    }
    expect(exits).toEqual([2, 2]);
    expect(err).toContain('Run with --help.');

    // How far the clones anonymize, set to a word it took for nothing.
    vi.stubEnv('SANDFORGE_ANONYMIZATION', 'all');
    await expect(main(['node', 'sandforge-mcp.ts'])).rejects.toThrow('exit 2');
    vi.unstubAllEnvs();
    expect(err).toContain('SANDFORGE_ANONYMIZATION is "all": everything has clone_record, ');
    expect(out.replace(/\s+/g, ' ')).toContain(
      'SANDFORGE_ANONYMIZATION neither everything nor standard',
    );
    // Which tools the variable reaches, and what of an environment.
    expect(out.replace(/\s+/g, ' ')).toContain(
      'SANDFORGE_ANONYMIZATION=everything clone_record, clone_records, clone_org_plan and ' +
        'checkpoint_replay go as with anonymizeEverything: true, and so does each forge and ' +
        'replay resource of env_apply; none asks for less',
    );
  });
});

describe('sandforge-mcp: the protocol', () => {
  it('agrees on the version initialize asks for when it serves it, and offers the newest it serves otherwise', async () => {
    const c = client();
    const asked = await c.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    const older = await c.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });

    expect(asked.result).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'sandforge' },
      instructions: expect.stringContaining('confirm, the alias of that org exactly') as string,
    });
    expect(older.result?.protocolVersion).toBe('2025-11-25');
    expect(HANDSHAKE_VERSIONS[0]).toBe('2025-11-25');
    await c.close();
  });

  it('serves a request of 2026-07-28 with no handshake: its result says it is complete and who answered', async () => {
    const c = client();

    const discovered = await c.request('server/discover', PER_REQUEST);
    const listed = await c.request('tools/list', PER_REQUEST);

    expect(PROTOCOL_VERSION).toBe('2026-07-28');
    expect(discovered.result).toMatchObject({
      resultType: 'complete',
      supportedVersions: ['2026-07-28'],
      capabilities: { tools: {} },
      cacheScope: 'public',
      _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'sandforge' } },
    });
    expect(listed.result).toMatchObject({
      resultType: 'complete',
      cacheScope: 'public',
      ttlMs: expect.any(Number) as number,
    });
    expect((listed.result?.tools as unknown[]).length).toBe(TOOLS.length);
    await c.close();
  });

  it('refuses a version it does not serve with -32022, naming the one a request can name', async () => {
    const c = client();

    const answer = await c.request('tools/list', {
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '1900-01-01',
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    });

    expect(answer.error).toEqual({
      code: ERROR.unsupportedVersion,
      message: 'Unsupported protocol version',
      data: { supported: ['2026-07-28'], requested: '1900-01-01' },
    });
    await c.close();
  });

  it('refuses with -32602 a request naming no version before initialize, and one of 2026-07-28 without its client capabilities', async () => {
    const c = client();

    const bare = await c.request('tools/list');
    const noCapabilities = await c.request('tools/list', {
      _meta: { 'io.modelcontextprotocol/protocolVersion': PROTOCOL_VERSION },
    });

    expect(bare.error?.code).toBe(ERROR.invalidParams);
    expect(bare.error?.message).toContain('or open with initialize');
    expect(noCapabilities.error?.code).toBe(ERROR.invalidParams);
    await c.close();
  });

  it('answers ping before the handshake, and serves tools/list after it with no _meta', async () => {
    const c = client();

    const pinged = await c.request('ping');
    await c.initialized();
    const listed = await c.request('tools/list');

    expect(pinged.result).toEqual({});
    expect(listed.result?.resultType).toBeUndefined();
    expect((listed.result?.tools as unknown[]).length).toBe(TOOLS.length);
    await c.close();
  });

  it('answers a line that is not JSON, a batch, an unknown method and an unknown tool with their JSON-RPC errors', async () => {
    const c = client();
    await c.initialized();

    c.write('{"jsonrpc":"2.0","id":');
    const parse = await c.nextMessage((m) => m.error?.code === ERROR.parse);
    c.write('[{"jsonrpc":"2.0","id":9,"method":"ping"}]');
    const batch = await c.nextMessage((m) => m.error?.code === ERROR.invalidRequest);
    const unknownMethod = await c.request('resources/list');
    const unknownTool = await c.request('tools/call', { name: 'run_apex', arguments: {} });

    expect(parse.id).toBeUndefined();
    expect(batch.error?.message).toContain('one message a line');
    expect(unknownMethod.error?.code).toBe(ERROR.methodNotFound);
    expect(unknownTool.error).toEqual({
      code: ERROR.invalidParams,
      message: 'Unknown tool: run_apex',
    });
    await c.close();
  });

  it('answers no notification, and reads a response as nothing to answer', async () => {
    const c = client();
    await c.initialized();

    c.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/roots/list_changed' }));
    c.write(JSON.stringify({ jsonrpc: '2.0', id: 77, result: {} }));
    const pinged = await c.request('ping');

    expect(pinged.result).toEqual({});
    // The initialize answer and the ping's: nothing for the two lines between.
    expect(c.received.map((m) => m.id)).toEqual([1, 2]);
    await c.close();
  });

  it('sends one message a line, with no line break inside it, whatever the script said', async () => {
    const { run } = scripts(() => ({ code: 0, stdout: '[]\n', stderr: 'one\ntwo\r\nthree\n' }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('checkpoint_list', { org: 'DEV' });

    expect(textOf(result)).toContain('one\ntwo\r\nthree');
    for (const line of c.lines) expect(line).not.toMatch(/[\r\n]/);
    await c.close();
  });
});

describe('sandforge-mcp: the tools', () => {
  it('lists the twenty-nine tools in one order every time, the reads read-only and what deletes or writes over destructive', async () => {
    const c = client();
    await c.initialized();

    const first = await c.request('tools/list');
    const second = await c.request('tools/list');

    const tools = first.result?.tools as Array<{
      name: string;
      annotations: { readOnlyHint: boolean; destructiveHint?: boolean };
    }>;
    expect(second.result?.tools).toEqual(tools);
    expect(tools.map((t) => t.name)).toEqual([
      'orgs',
      'seed_templates',
      'seed_run',
      'clone_record',
      'clone_records',
      'clone_org_plan',
      'clone_org',
      'runs_left',
      'run_remove',
      'run_status',
      'run_stop',
      'answer_read',
      'checkpoint_list',
      'checkpoint_preview',
      'checkpoint_take',
      'checkpoint_rewind',
      'checkpoint_undo',
      'checkpoint_delete',
      'checkpoint_replay',
      'checkpoint_replay_remove',
      'empty_preview',
      'empty_run',
      'empty_undo',
      'env_plan',
      'env_apply',
      'env_destroy',
      'env_audit',
      'dataops_verify',
      'pipeline_plan',
    ]);
    const hints = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
    for (const name of [
      // It reads the CLI's list of its orgs.
      'orgs',
      'seed_templates',
      // It reads what this machine keeps of the runs, and asks sf for the org's id.
      'runs_left',
      'run_status',
      // It reads an answer this machine kept.
      'answer_read',
      'checkpoint_list',
      'checkpoint_preview',
      'empty_preview',
      'env_plan',
      // A pipeline's plan reads its orgs, on a copy of its store.
      'pipeline_plan',
    ]) {
      expect(hints[name], name).toMatchObject({ readOnlyHint: true });
      expect(hints[name]?.destructiveHint, name).toBeUndefined();
    }
    for (const name of [
      'run_remove',
      'checkpoint_rewind',
      'checkpoint_undo',
      'checkpoint_delete',
      // A replay given again takes back first what the replays before it created.
      'checkpoint_replay',
      'checkpoint_replay_remove',
      'empty_run',
      'empty_undo',
      // An apply takes back the runs a replace or a resource the file dropped held.
      'env_apply',
      'env_destroy',
    ]) {
      expect(hints[name], name).toEqual(
        expect.objectContaining({ readOnlyHint: false, destructiveHint: true }),
      );
    }
    // A plan is kept on this machine, a clone of the whole org inserts, a
    // run stopped keeps what it wrote, and an audit given save keeps the jobs
    // it read: none deletes or writes over.
    for (const name of [
      'seed_run',
      'clone_record',
      'clone_records',
      'clone_org_plan',
      'clone_org',
      'run_stop',
      'checkpoint_take',
      'env_audit',
      // A verification is kept in the audit trail of the store it read.
      'dataops_verify',
    ]) {
      expect(hints[name], name).toEqual(
        expect.objectContaining({ readOnlyHint: false, destructiveHint: false }),
      );
    }
    await c.close();
  });

  it('gives each tool an object schema that names no other argument than those it reads', () => {
    for (const { definition } of TOOLS) {
      expect(definition.inputSchema, definition.name).toMatchObject({
        type: 'object',
        additionalProperties: false,
      });
      expect(definition.inputSchema.$schema, definition.name).toBeUndefined();
    }
    const rewind = TOOLS.find((t) => t.definition.name === 'checkpoint_rewind');
    expect(rewind?.definition.inputSchema.required).toEqual(['org', 'checkpoint']);
    for (const name of ['env_plan', 'env_apply', 'env_destroy', 'env_audit']) {
      const env = TOOLS.find((t) => t.definition.name === name);
      expect(env?.definition.inputSchema.required, name).toEqual(['file', 'org']);
    }
  });

  it('lists the built-in templates by their English names, running no script', async () => {
    const { ran, run } = scripts();
    const c = client(run);
    await c.initialized();

    const result = await c.call('seed_templates', {});

    const { templates } = result.structuredContent as {
      templates: Array<{ id: string; name: string; description: string; records: number }>;
    };
    expect(templates.map((t) => t.id)).toEqual(PREBUILT_SEED_TEMPLATES.map((t) => t.id));
    expect(templates[0]).toMatchObject({
      id: 'prebuilt-crm-starter',
      name: 'CRM Starter',
      records: 295,
    });
    for (const template of templates) {
      expect(template.name).not.toMatch(/^seed\.templates\./);
      expect(template.description).not.toMatch(/^seed\.templates\./);
    }
    expect(result.isError).toBe(false);
    expect(ran).toEqual([]);
    await c.close();
  });
});

describe('sandforge-mcp: confirm', () => {
  /** Every call that writes to an org, as it would be made without confirm. */
  const WRITES: Array<{ tool: string; org: string; args: Record<string, unknown> }> = [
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

  it('refuses a write without confirm, or with another alias, before any script runs', async () => {
    const { ran, run } = scripts();
    const c = client(run);
    await c.initialized();

    for (const { tool, org, args } of WRITES) {
      for (const confirm of [undefined, `${org}2`, org.toLowerCase(), ` ${org}`]) {
        const result = await c.call(tool, confirm === undefined ? args : { ...args, confirm });
        expect(result.isError, `${tool} ${String(confirm)}`).toBe(true);
        expect(result.structuredContent).toMatchObject({ refusal: { code: 'CONFIRM' } });
        expect(textOf(result)).toContain(`${tool} writes to ${org}`);
        expect(textOf(result)).toContain(`Give confirm: "${org}"`);
        expect(textOf(result)).toContain('Refused: nothing was read or written.');
      }
    }
    expect(ran).toEqual([]);
    await c.close();
  });

  it('runs a dry run and a read with no confirm', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    await c.call('seed_run', { org: 'DEV', template: 'prebuilt-crm-starter', dryRun: true });
    await c.call('clone_record', {
      source: 'SRC',
      target: 'SB',
      recordId: '001000000000001AAA',
      dryRun: true,
    });
    await c.call('checkpoint_preview', { org: 'DEV' });
    await c.call('checkpoint_take', { org: 'DEV', estimate: true });
    await c.call('checkpoint_list', { org: 'DEV' });
    await c.call('env_plan', { file: 'envs/sandforge.yaml', org: 'SB' });
    await c.call('env_plan', {
      file: '/repo/sandforge.yaml',
      org: 'SB',
      failOnDrift: true,
      acceptEmails: true,
    });

    expect(ran).toEqual([
      {
        script: 'sandforge-seed',
        args: ['--target', 'DEV', '--template', 'prebuilt-crm-starter', '--dry-run', '--json'],
      },
      {
        script: 'sandforge-clone',
        args: [
          '--record',
          '001000000000001AAA',
          '--source',
          'SRC',
          '--target',
          'SB',
          '--dry-run',
          '--json',
        ],
      },
      {
        script: 'sandforge-checkpoint',
        args: ['preview', '--org', 'DEV', '--checkpoint', 'latest', '--json'],
      },
      { script: 'sandforge-checkpoint', args: ['take', '--org', 'DEV', '--estimate', '--json'] },
      { script: 'sandforge-checkpoint', args: ['list', '--org', 'DEV', '--json'] },
      // The replays into the org, read off this machine as its checkpoints are.
      { script: 'sandforge-checkpoint', args: ['replays', '--target', 'DEV', '--json'] },
      {
        script: 'sandforge-env',
        args: ['plan', '--file', 'envs/sandforge.yaml', '--org', 'SB', '--json'],
      },
      {
        script: 'sandforge-env',
        args: [
          'plan',
          '--file',
          '/repo/sandforge.yaml',
          '--org',
          'SB',
          '--fail-on-drift',
          '--accept-emails',
          '--json',
        ],
      },
    ]);
    await c.close();
  });

  it('runs a confirmed write with the line its script takes: --yes where the script would ask, --json always', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    await c.call('seed_run', {
      org: 'DEV',
      objects: [
        { objectApiName: 'Account', count: 5 },
        { objectApiName: 'Contact', count: 10 },
      ],
      dryRun: false,
      confirm: 'DEV',
    });
    await c.call('clone_record', {
      source: 'SRC',
      target: 'SB',
      recordId: '001000000000001AAA',
      depth: 2,
      maxNodes: 80,
      dryRun: false,
      confirm: 'SB',
      acceptAutomation: true,
    });
    await c.call('clone_record', {
      source: 'SRC',
      target: 'SB',
      recordId: '001000000000001AAA',
      depth: 'full',
      dryRun: false,
      confirm: 'SB',
    });
    for (const module of ['seed', 'forge', 'sync']) {
      await c.call('run_remove', { module, org: 'DEV', run: '/runs/a b.json', confirm: 'DEV' });
    }
    await c.call('checkpoint_take', {
      org: 'DEV',
      name: 'Before UAT',
      objects: ['Account', 'Case'],
    });
    await c.call('checkpoint_rewind', {
      org: 'DEV',
      checkpoint: 'Before UAT',
      confirm: 'DEV',
      acceptAutomation: true,
      acceptEmails: true,
      acceptNoUndo: true,
      acceptRecreate: true,
      acceptOutside: true,
      acceptUnseen: true,
      acceptUnmask: true,
      acceptErased: true,
      acceptStaging: true,
    });
    await c.call('checkpoint_rewind', { org: 'DEV', checkpoint: 'Before UAT', confirm: 'DEV' });
    await c.call('checkpoint_undo', {
      org: 'DEV',
      checkpoint: 'Before UAT',
      confirm: 'DEV',
      acceptAutomation: true,
      acceptEmails: true,
      acceptUnmask: true,
      acceptErased: true,
      acceptStaging: true,
    });
    await c.call('checkpoint_undo', { org: 'DEV', checkpoint: 'Before UAT', confirm: 'DEV' });
    await c.call('checkpoint_delete', { org: 'DEV', checkpoint: 'Before UAT', confirm: 'DEV' });
    await c.call('env_apply', { file: 'sandforge.yaml', org: 'SB', confirm: 'SB' });
    await c.call('env_apply', {
      file: 'sandforge.yaml',
      org: 'SB',
      confirm: 'SB',
      replace: ['accounts', 'case-contacts'],
      acceptNoState: true,
      acceptEmails: true,
    });
    await c.call('env_destroy', { file: 'sandforge.yaml', org: 'SB', confirm: 'SB' });
    await c.call('env_destroy', {
      file: 'sandforge.yaml',
      org: 'SB',
      confirm: 'SB',
      includeChanged: true,
    });

    expect(ran).toEqual([
      {
        script: 'sandforge-seed',
        args: ['--target', 'DEV', '--object', 'Account:5', '--object', 'Contact:10', '--json'],
      },
      {
        script: 'sandforge-clone',
        args: [
          '--record',
          '001000000000001AAA',
          '--source',
          'SRC',
          '--target',
          'SB',
          '--depth',
          'custom',
          '--custom-depth',
          '2',
          '--max-nodes',
          '80',
          '--accept-automation',
          '--json',
        ],
      },
      {
        script: 'sandforge-clone',
        args: [
          '--record',
          '001000000000001AAA',
          '--source',
          'SRC',
          '--target',
          'SB',
          '--depth',
          'full',
          '--json',
        ],
      },
      {
        script: 'sandforge-seed',
        args: ['--remove', '/runs/a b.json', '--target', 'DEV', '--json'],
      },
      {
        script: 'sandforge-clone',
        args: ['--remove', '/runs/a b.json', '--target', 'DEV', '--json'],
      },
      {
        script: 'sandforge-sync',
        args: ['--remove', '/runs/a b.json', '--target', 'DEV', '--json'],
      },
      {
        script: 'sandforge-checkpoint',
        args: [
          'take',
          '--org',
          'DEV',
          '--name',
          'Before UAT',
          '--object',
          'Account',
          '--object',
          'Case',
          '--json',
        ],
      },
      {
        script: 'sandforge-checkpoint',
        args: [
          'rewind',
          '--org',
          'DEV',
          '--checkpoint',
          'Before UAT',
          '--yes',
          '--accept-automation',
          '--accept-emails',
          '--accept-no-undo',
          '--accept-recreate',
          '--accept-outside',
          '--accept-unseen',
          '--accept-unmask',
          '--accept-erased',
          '--accept-staging',
          '--json',
        ],
      },
      {
        script: 'sandforge-checkpoint',
        args: ['rewind', '--org', 'DEV', '--checkpoint', 'Before UAT', '--yes', '--json'],
      },
      {
        script: 'sandforge-checkpoint',
        args: [
          'undo',
          '--org',
          'DEV',
          '--checkpoint',
          'Before UAT',
          '--yes',
          '--accept-automation',
          '--accept-emails',
          '--accept-unmask',
          '--accept-erased',
          '--accept-staging',
          '--json',
        ],
      },
      {
        script: 'sandforge-checkpoint',
        args: ['undo', '--org', 'DEV', '--checkpoint', 'Before UAT', '--yes', '--json'],
      },
      {
        script: 'sandforge-checkpoint',
        args: ['delete', '--org', 'DEV', '--checkpoint', 'Before UAT', '--yes', '--json'],
      },
      {
        script: 'sandforge-env',
        args: ['apply', '--file', 'sandforge.yaml', '--org', 'SB', '--yes', '--json'],
      },
      {
        script: 'sandforge-env',
        args: [
          'apply',
          '--file',
          'sandforge.yaml',
          '--org',
          'SB',
          '--replace',
          'accounts',
          '--replace',
          'case-contacts',
          '--accept-no-state',
          '--accept-emails',
          '--yes',
          '--json',
        ],
      },
      {
        script: 'sandforge-env',
        args: ['destroy', '--file', 'sandforge.yaml', '--org', 'SB', '--yes', '--json'],
      },
      {
        script: 'sandforge-env',
        args: [
          'destroy',
          '--file',
          'sandforge.yaml',
          '--org',
          'SB',
          '--include-changed',
          '--yes',
          '--json',
        ],
      },
    ]);
    await c.close();
  });

  it('limits a rewind and its preview to the objects named, each as an --object of the script, and refuses a name that is no API name before any script runs', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    await c.call('checkpoint_preview', { org: 'DEV', objects: ['Contact', 'Case'] });
    await c.call('checkpoint_rewind', {
      org: 'DEV',
      checkpoint: 'Before UAT',
      confirm: 'DEV',
      objects: ['Contact'],
    });
    const refused = await c.call('checkpoint_rewind', {
      org: 'DEV',
      checkpoint: 'Before UAT',
      confirm: 'DEV',
      objects: ['--accept-outside'],
    });

    expect(ran).toEqual([
      {
        script: 'sandforge-checkpoint',
        args: [
          'preview',
          '--org',
          'DEV',
          '--checkpoint',
          'latest',
          '--object',
          'Contact',
          '--object',
          'Case',
          '--json',
        ],
      },
      {
        script: 'sandforge-checkpoint',
        args: [
          'rewind',
          '--org',
          'DEV',
          '--checkpoint',
          'Before UAT',
          '--yes',
          '--object',
          'Contact',
          '--json',
        ],
      },
    ]);
    expect(JSON.stringify(refused)).toContain('objects');
    await c.close();
  });

  it('refuses, before any script runs, a value the script would read as a flag and an argument the tool does not read', async () => {
    const { ran, run } = scripts();
    const c = client(run);
    await c.initialized();

    const refusals = [
      await c.call('checkpoint_preview', { org: '--dry-run' }),
      await c.call('checkpoint_preview', { org: 'DEV', checkpoint: '--yes' }),
      await c.call('run_remove', { module: 'seed', org: 'DEV', run: '-x', confirm: 'DEV' }),
      await c.call('clone_record', {
        source: 'SRC',
        target: 'SB',
        recordId: 'not-an-id',
        dryRun: true,
      }),
      // A misspelt dryRun is no dry run: refused, never read as one left out.
      await c.call('seed_run', { org: 'DEV', template: 'prebuilt-crm-starter', dry_run: true }),
      await c.call('checkpoint_list', { org: 'DEV', store: '/elsewhere' }),
      // Every org's checkpoints would put the other orgs' names and aliases in the agent's context.
      await c.call('checkpoint_list', {}),
      await c.call('env_plan', { file: '--org=PROD', org: 'SB' }),
      await c.call('env_plan', { org: 'SB' }),
      await c.call('env_apply', {
        file: 'sandforge.yaml',
        org: 'SB',
        confirm: 'SB',
        replace: ['--replace-drifted'],
      }),
      // Not offered: a reset, a destroy by rewind, an apply's acceptance of automation.
      await c.call('env_destroy', {
        file: 'sandforge.yaml',
        org: 'SB',
        confirm: 'SB',
        rewind: true,
      }),
      await c.call('env_apply', {
        file: 'sandforge.yaml',
        org: 'SB',
        confirm: 'SB',
        acceptAutomation: true,
      }),
    ];

    for (const result of refusals) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
      expect(textOf(result)).toContain('Nothing was run.');
    }
    expect(textOf(refusals[4] as CallResult)).toContain('dryRun');
    expect(ran).toEqual([]);
    await c.close();
  });
});

describe("sandforge-mcp: a script's answer", () => {
  it("answers with the script's JSON beside its exit code and its lines; partial and unstable are answers, a refusal is an error", async () => {
    const answers: Record<string, Partial<CommandRun>> = {
      done: { code: 0, stdout: '{"status":"success"}\n', stderr: 'read again, nothing differs\n' },
      partial: { code: 3, stdout: '{"status":"partial"}', stderr: '' },
      unstable: { code: 4, stdout: '{"status":"unstable"}', stderr: '' },
      refused: {
        code: 1,
        stdout: '{"refusal":{"code":"PRODUCTION","message":"a production org"}}',
        stderr: 'a production org\n',
      },
      stopped: { code: 130, stdout: '', stderr: 'interrupted\n' },
    };
    let next = 'done';
    const { run } = scripts(() => answers[next] ?? {});
    const c = client(run);
    await c.initialized();

    const results: Record<string, CallResult> = {};
    for (const name of Object.keys(answers)) {
      next = name;
      results[name] = await c.call('checkpoint_preview', { org: 'DEV', checkpoint: 'baseline' });
    }

    expect(results.done).toMatchObject({
      isError: false,
      structuredContent: { exitCode: 0, answer: { status: 'success' } },
    });
    expect(textOf(results.done as CallResult)).toBe(
      'ran: pnpm exec tsx packages/extension/cli/sandforge-checkpoint.ts preview --org DEV ' +
        '--checkpoint baseline --json\nexit 0: done\n\nread again, nothing differs',
    );
    expect(JSON.parse(results.done?.content[1]?.text ?? '')).toEqual(
      results.done?.structuredContent,
    );
    expect(results.partial).toMatchObject({ isError: false, structuredContent: { exitCode: 3 } });
    expect(results.unstable).toMatchObject({ isError: false, structuredContent: { exitCode: 4 } });
    expect(results.refused).toMatchObject({
      isError: true,
      structuredContent: { exitCode: 1, answer: { refusal: { code: 'PRODUCTION' } } },
    });
    expect(results.stopped).toMatchObject({ isError: true, structuredContent: { exitCode: 130 } });
    expect(textOf(results.stopped as CallResult)).toContain('exit 130: stopped by SIGINT');
    await c.close();
  });

  it('says partial, not done, of a run that exits 0 having left records, wherever its JSON says so', () => {
    const served = { flags: {} };
    const run = { script: 'sandforge-clone' as const, args: ['--json'] };
    const exitLine = (stdout: string): string | undefined =>
      textOf(resultOf(served, run, { code: 0, stdout, stderr: '' }) as CallResult)
        .split('\n')
        .find((line) => line.startsWith('exit '));

    for (const partial of ['{"result":{"status":"partial"}}', '{"status":"partial"}']) {
      expect(exitLine(partial)).toBe(
        'exit 0: partial: records were left, refused or not checked, each said with why',
      );
    }
    for (const done of ['{"result":{"status":"success"}}', '{"status":"success"}', '{}', '']) {
      expect(exitLine(done)).toBe('exit 0: done');
    }
  });

  it('gives back a question the script asked as the call’s error, in its words, for the person using the agent to answer', async () => {
    const question =
      "Delete 'baseline' from this machine? DEV can no longer be rewound to it. The org is not " +
      'touched. [y/N]\nno terminal to answer: give --yes to go ahead without the question.\n';
    const { run } = scripts(() => ({ code: 2, stderr: question }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('checkpoint_delete', {
      org: 'DEV',
      checkpoint: 'baseline',
      confirm: 'DEV',
    });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Delete 'baseline' from this machine?");
    expect(textOf(result)).toContain('It is a question for the person using you');
    expect(exitWords(2)).toContain('nothing was written');
    await c.close();
  });

  it('names acceptErased as the parameter a rewind refused for an erasure since its checkpoint stands for', async () => {
    const refusal =
      "DataOps erased a person's records from DEV (Contact) on 2026-11-22 08:15 UTC, after this " +
      'checkpoint was taken. Rewind refused; accept it in the preview of the Checkpoint panel, ' +
      'or give --accept-erased to sandforge checkpoint rewind, to rewind all the same. No record ' +
      'was written.';
    const { run } = scripts(() => ({
      code: 1,
      stdout: JSON.stringify({ refusal: { code: 'REWIND_PREDATES_ERASURE', message: refusal } }),
      stderr: `${refusal}\n`,
    }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('checkpoint_rewind', {
      org: 'DEV',
      checkpoint: 'baseline',
      confirm: 'DEV',
    });

    expect(textOf(result)).toContain(
      "--accept-erased, named above, is this tool's acceptErased: true. Give it only once the " +
        'person using you has accepted what it lets through.',
    );
    await c.close();
  });

  it('names acceptUnmask and acceptErased as what an undo refused for a masking and an erasure since its rewind stands for, never given on its own', async () => {
    const { message, code } = undoPredatesRefusal(
      'DEV',
      {
        maskedSince: { fields: ['Contact.Email'], at: '2026-11-22T08:15:00.000Z' },
        erasedSince: { objects: ['Contact'], at: '2026-11-22T09:15:00.000Z' },
      },
      {},
      'No record was written.',
    ) as { code: string; message: string };
    const { run } = scripts(() => ({
      code: 1,
      stdout: JSON.stringify({ refusal: { code, message } }),
      stderr: `${message}\n`,
    }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('checkpoint_undo', {
      org: 'DEV',
      checkpoint: 'baseline',
      confirm: 'DEV',
    });

    expect(result.isError).toBe(true);
    for (const [flag, param] of [
      ['--accept-unmask', 'acceptUnmask'],
      ['--accept-erased', 'acceptErased'],
    ]) {
      expect(textOf(result)).toContain(
        `${flag}, named above, is this tool's ${param}: true. Give it only once the person ` +
          'using you has accepted what it lets through.',
      );
    }
    await c.close();
  });

  it('names acceptUnseen as the parameter a rewind refused for what its user cannot see stands for', async () => {
    const refusal =
      "Deleting 2 Account record(s) created since also deletes what tester@example.com can't " +
      "see under them in Task: Rewind can't count those. Rewind refused; give --accept-unseen " +
      'to rewind all the same. No record was written.';
    const { run } = scripts(() => ({
      code: 1,
      stdout: JSON.stringify({ refusal: { code: 'UNSEEN', message: refusal } }),
      stderr: `${refusal}\n`,
    }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('checkpoint_rewind', {
      org: 'DEV',
      checkpoint: 'baseline',
      confirm: 'DEV',
    });

    expect(textOf(result)).toContain(
      "--accept-unseen, named above, is this tool's acceptUnseen: true. Give it only once the " +
        'person using you has accepted what it lets through.',
    );
    await c.close();
  });

  it.each([['checkpoint_rewind', 'rewind'] as const, ['checkpoint_undo', 'undo'] as const])(
    'names acceptStaging as the person’s answer when %s is refused in a sandbox marked Staging',
    async (tool, act) => {
      const { code, message } = stagingRefusal('UAT', act);
      const { run } = scripts(() => ({
        code: 1,
        stdout: JSON.stringify({ refusal: { code, message } }),
        stderr: `${message}\n`,
      }));
      const c = client(run);
      await c.initialized();

      const result = await c.call(tool, { org: 'UAT', checkpoint: 'baseline', confirm: 'UAT' });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain(
        "--accept-staging, named above, is this tool's acceptStaging: true. Give it only once " +
          'the person using you has accepted what it lets through.',
      );
      await c.close();
    },
  );

  it('names the parameter a flag the script names stands for, as the person’s to give', async () => {
    const refusal =
      'DEV: what runs as the rewind writes could not all be read, so automation may run. Rewind ' +
      'refused; give --accept-automation to rewind all the same. No record was written.';
    const { run } = scripts(() => ({
      code: 1,
      stdout: JSON.stringify({ refusal: { code: 'AUTOMATION', message: refusal } }),
      stderr: `${refusal}\n`,
    }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('checkpoint_rewind', {
      org: 'DEV',
      checkpoint: 'baseline',
      confirm: 'DEV',
    });

    expect(textOf(result)).toContain(
      "--accept-automation, named above, is this tool's acceptAutomation: true. Give it only " +
        'once the person using you has accepted what it lets through.',
    );
    expect(textOf(result)).not.toContain('acceptNoUndo');
    await c.close();
  });

  it('names acceptEmails where a rewind or an undo is refused for the emails the org delivers, and never takes it from acceptAutomation', async () => {
    const refusal =
      'DEV delivers every email its automation sends (Setup > Deliverability: All email). ' +
      'Nothing was written. Add --accept-emails to rewind all the same.';
    const { run, ran } = scripts(() => ({
      code: 1,
      stdout: JSON.stringify({ refusal: { code: 'EMAILS_DELIVERED', message: refusal } }),
      stderr: `${refusal}\n`,
    }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('checkpoint_rewind', {
      org: 'DEV',
      checkpoint: 'baseline',
      confirm: 'DEV',
      acceptAutomation: true,
    });

    expect(textOf(result)).toContain(
      "--accept-emails, named above, is this tool's acceptEmails: true. Give it only once the " +
        'person using you has accepted what it lets through.',
    );
    expect(ran[0]?.args).toContain('--accept-automation');
    expect(ran[0]?.args).not.toContain('--accept-emails');
    await c.close();
  });

  it('hands muteAutomation to a rewind and an undo as --mute-automation, and names it where their refusal names the flag', async () => {
    // The rewind's refusal for the emails said "--mute-automation keeps quiet
    // ..." to a reader whose checkpoint_rewind and checkpoint_undo took no
    // such parameter, though the script's rewind and undo take the flag.
    const refusal =
      'DEV delivers every email its automation sends (Setup > Deliverability: All email), and ' +
      'flow "Welcome Email" on Contact sends some as the rewind writes. Nothing was written. ' +
      "Add --accept-emails to rewind all the same, set the org's deliverability to System " +
      'email only, or turn off what sends them. --mute-automation keeps quiet flow "Welcome ' +
      'Email" on Contact, which tests a bypass a permission set of DEV holds.';
    const { run, ran } = scripts((_script, args) =>
      args.includes('--mute-automation')
        ? { code: 0, stdout: '{}' }
        : {
            code: 1,
            stdout: JSON.stringify({ refusal: { code: 'EMAILS_DELIVERED', message: refusal } }),
            stderr: `${refusal}\n`,
          },
    );
    const c = client(run);
    await c.initialized();
    const asked = { org: 'DEV', checkpoint: 'baseline', confirm: 'DEV' };

    const rewound = await c.call('checkpoint_rewind', asked);
    const undone = await c.call('checkpoint_undo', asked);
    const muted = await c.call('checkpoint_rewind', { ...asked, muteAutomation: true });
    const undoMuted = await c.call('checkpoint_undo', { ...asked, muteAutomation: true });

    for (const answered of [rewound, undone]) {
      expect(textOf(answered)).toContain(
        "--mute-automation, named above, is this tool's muteAutomation: true. Give it only once " +
          'the person using you has accepted what it lets through.',
      );
    }
    for (const answered of [muted, undoMuted]) expect(answered.isError).toBe(false);
    expect(ran.map(({ args }) => args.includes('--mute-automation'))).toEqual([
      false,
      false,
      true,
      true,
    ]);
    await c.close();
  });

  it('hands acceptEmails to a seed and a clone as --accept-emails, never from acceptAutomation, and names it where they are refused for the emails', async () => {
    const refusal =
      'DEV delivers every email its automation sends (Setup > Deliverability: All email). ' +
      'Nothing was written. Add --accept-emails to seed all the same.';
    const { run, ran } = scripts(() => ({ code: 1, stderr: `${refusal}\n` }));
    const c = client(run);
    await c.initialized();

    const seeded = await c.call('seed_run', {
      org: 'DEV',
      template: 'prebuilt-crm-starter',
      dryRun: false,
      confirm: 'DEV',
    });
    await c.call('seed_run', {
      org: 'DEV',
      template: 'prebuilt-crm-starter',
      dryRun: false,
      confirm: 'DEV',
      acceptEmails: true,
    });
    const cloned = await c.call('clone_record', {
      source: 'SRC',
      target: 'SB',
      recordId: '001000000000001AAA',
      dryRun: false,
      confirm: 'SB',
      acceptAutomation: true,
    });
    await c.call('clone_record', {
      source: 'SRC',
      target: 'SB',
      recordId: '001000000000001AAA',
      dryRun: false,
      confirm: 'SB',
      acceptEmails: true,
    });

    const named =
      "--accept-emails, named above, is this tool's acceptEmails: true. Give it only once the " +
      'person using you has accepted what it lets through.';
    expect(textOf(seeded)).toContain(named);
    expect(textOf(cloned)).toContain(named);
    expect(ran.map((line) => line.args.includes('--accept-emails'))).toEqual([
      false,
      true,
      false,
      true,
    ]);
    expect(ran[2]?.args).toContain('--accept-automation');
    expect(ran[3]?.args).not.toContain('--accept-automation');
    await c.close();
  });

  it('hands acceptStaging to a seed and to the plan of a whole org as --accept-staging, and names it where they are refused', async () => {
    const refusal =
      'DEV is a sandbox marked Staging, which may hold real data. SandForge asks before a seed ' +
      'writes more than 10,000 records there. Seed refused; give --accept-staging to run it all ' +
      'the same. No record was written.';
    const { run, ran } = scripts(() => ({
      code: 1,
      stderr: `refused (STAGING_UNCONFIRMED): ${refusal}\n`,
    }));
    const c = client(run);
    await c.initialized();
    const seed = {
      org: 'DEV',
      template: 'prebuilt-crm-starter',
      dryRun: false,
      confirm: 'DEV',
    };
    const plan = { source: 'SRC', target: 'DEV' };

    const said = [
      await c.call('seed_run', seed),
      await c.call('seed_run', { ...seed, acceptStaging: true }),
      await c.call('clone_org_plan', plan),
      await c.call('clone_org_plan', { ...plan, acceptStaging: true }),
    ];

    for (const answer of said) {
      expect(textOf(answer)).toContain(
        "--accept-staging, named above, is this tool's acceptStaging: true.",
      );
    }
    expect(ran.map((line) => line.args.includes('--accept-staging'))).toEqual([
      false,
      true,
      false,
      true,
    ]);
    await c.close();
  });

  it('says how to take a seed or a clone back, from the run file or the journal its answer names', async () => {
    const { run } = scripts((script) => ({
      stdout: JSON.stringify(
        script === 'sandforge-seed'
          ? { runFile: '/j/seed-runs/r1.ndjson' }
          : { journal: '/j/forge-runs/f1.ndjson' },
      ),
    }));
    const c = client(run);
    await c.initialized();

    const seeded = await c.call('seed_run', {
      org: 'DEV',
      template: 'prebuilt-crm-starter',
      dryRun: false,
      confirm: 'DEV',
    });
    const cloned = await c.call('clone_record', {
      source: 'SRC',
      target: 'SB',
      recordId: '001000000000001AAA',
      dryRun: false,
      confirm: 'SB',
    });
    const dry = await c.call('seed_run', {
      org: 'DEV',
      template: 'prebuilt-crm-starter',
      dryRun: true,
    });

    expect(textOf(seeded)).toContain(
      'run_remove with module "seed" and run "/j/seed-runs/r1.ndjson" deletes what this run created.',
    );
    expect(textOf(cloned)).toContain(
      'run_remove with module "forge" and run "/j/forge-runs/f1.ndjson" deletes what this run created.',
    );
    expect(textOf(dry)).not.toContain('run_remove');
    await c.close();
  });

  it('says how to take back a seed, a clone or an apply stopped part way, as it does one that went through', async () => {
    // Stopped by Ctrl-C, a kill or a closed terminal, a seed or a clone said
    // "stopped by SIGINT" and nothing that took back what it had written.
    const { run } = scripts((script) => ({
      code: 130,
      stdout: JSON.stringify(
        script === 'sandforge-seed'
          ? { runFile: '/j/seed-runs/r1.ndjson', interrupted: true }
          : { journal: '/j/forge-runs/f1.ndjson', interrupted: true },
      ),
      stderr: 'interrupted\n',
    }));
    const c = client(run);
    await c.initialized();

    const seeded = await c.call('seed_run', {
      org: 'DEV',
      template: 'prebuilt-crm-starter',
      dryRun: false,
      confirm: 'DEV',
    });
    const cloned = await c.call('clone_record', {
      source: 'SRC',
      target: 'SB',
      recordId: '001000000000001AAA',
      dryRun: false,
      confirm: 'SB',
    });
    const applied = await c.call('env_apply', { file: 'sandforge.yaml', org: 'SB', confirm: 'SB' });

    for (const result of [seeded, cloned, applied]) {
      expect(result.structuredContent.exitCode).toBe(130);
      expect(textOf(result)).toContain('exit 130: stopped by SIGINT before it was through');
      expect(textOf(result)).toContain(
        'It stopped part way, between two calls to the org: what it wrote is kept, and said above.',
      );
    }
    expect(textOf(seeded)).toContain(
      'run_remove with module "seed" and run "/j/seed-runs/r1.ndjson" deletes what this run created.',
    );
    expect(textOf(cloned)).toContain(
      'run_remove with module "forge" and run "/j/forge-runs/f1.ndjson" deletes what this run created.',
    );
    expect(textOf(applied)).toContain(
      'env_destroy with file "sandforge.yaml" and org "SB" deletes this environment from the org.',
    );
    await c.close();
  });

  it('says how to take back a seed an error ended once it had written, and nothing of one that wrote nothing', async () => {
    const failure = {
      tool: 'sandforge-seed',
      exitCode: 1,
      refused: { code: 'FAILED', message: 'ENOSPC: no space left on device' },
    };
    const seed = async (answer: object) => {
      const { run } = scripts(() => ({
        code: 1,
        stdout: JSON.stringify(answer),
        stderr: 'ENOSPC: no space left on device\n',
      }));
      const c = client(run);
      await c.initialized();
      const seeded = await c.call('seed_run', {
        org: 'DEV',
        template: 'prebuilt-crm-starter',
        dryRun: false,
        confirm: 'DEV',
      });
      await c.close();
      return seeded;
    };
    const result = {
      status: 'failure',
      objectResults: [{ objectApiName: 'Account', recordsCreated: 2 }],
      totalRecordsCreated: 2,
    };

    const wrote = await seed({
      ...failure,
      target: 'DEV',
      dryRun: false,
      result,
      runFile: '/j/seed-runs/r1.ndjson',
    });

    expect(wrote.isError).toBe(true);
    expect(wrote.structuredContent).toMatchObject({
      exitCode: 1,
      refused: failure.refused,
      answer: { result },
    });
    expect(textOf(wrote)).toContain(
      'run_remove with module "seed" and run "/j/seed-runs/r1.ndjson" deletes what this run created.',
    );
    expect(textOf(await seed(failure))).not.toContain('run_remove');
  });

  it('says how to take back a clone whose target went away part way, which exits as a failure', async () => {
    const { run } = scripts(() => ({
      code: 1,
      stdout: JSON.stringify({
        journal: '/j/forge-runs/f1.ndjson',
        error: 'The target could no longer be written to.',
      }),
      stderr: 'The target could no longer be written to.\n',
    }));
    const c = client(run);
    await c.initialized();

    const cloned = await c.call('clone_record', {
      source: 'SRC',
      target: 'SB',
      recordId: '001000000000001AAA',
      dryRun: false,
      confirm: 'SB',
    });

    expect(cloned.structuredContent.exitCode).toBe(1);
    expect(textOf(cloned)).toContain(
      'It stopped part way, between two calls to the org: what it wrote is kept, and said above.',
    );
    expect(textOf(cloned)).toContain(
      'run_remove with module "forge" and run "/j/forge-runs/f1.ndjson" deletes what this run created.',
    );
    await c.close();
  });

  it('previews a removal of a Seed, Forge or Sync run without confirm, as --preview', async () => {
    // Refused for a Sync run, an agent asked to take one back had to give
    // values back and delete to learn what the removal would do.
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    for (const module of ['seed', 'forge', 'sync']) {
      const previewed = await c.call('run_remove', {
        module,
        org: 'DEV',
        run: 'run.json',
        preview: true,
      });
      expect(previewed.isError, module).toBe(false);
    }
    const unconfirmed = await c.call('run_remove', {
      module: 'sync',
      org: 'DEV',
      run: 'run.json',
    });

    expect(textOf(unconfirmed)).toContain(
      'Before it, run_remove with preview: true says what it would do, writing nothing',
    );
    const line = ['--remove', 'run.json', '--target', 'DEV', '--preview', '--json'];
    expect(ran).toEqual([
      { script: 'sandforge-seed', args: line },
      { script: 'sandforge-clone', args: line },
      { script: 'sandforge-sync', args: line },
    ]);
    await c.close();
  });

  it('says of a Sync run that only wrote over records, asked to be removed without confirm, that none is deleted', async () => {
    // Told that its removal deletes what it created, the person agreed to
    // deletes that never came, and nothing said that values were given back.
    const journalDir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-over-'));
    try {
      const recorder = nodeSyncRunCreations(journalDir).recorder({
        runId: 'sync-1',
        configId: 'config-1',
        configName: 'Accounts',
        sourceOrgId: '00D000000000001AAA',
        targetOrgId: '00D000000000002AAA',
      });
      await recorder.writing?.('Account', 1);
      recorder.overwriting?.('Account', 'sync-before-1', ['001000000000001AAA']);
      recorder.overwrote?.('Account', []);
      await recorder.end({ status: 'success' });
      const { ran, run } = scripts(() => ({ stdout: '{}' }));
      const c = client(run, { journalDir });
      await c.initialized();

      const unconfirmed = await c.call('run_remove', { module: 'sync', org: 'DEV', run: 'sync-1' });

      expect(unconfirmed.structuredContent).toMatchObject({ refusal: { code: 'CONFIRM' } });
      expect(textOf(unconfirmed)).toContain(
        'gives the records the run wrote over their values from before back, and deletes none',
      );
      expect(textOf(unconfirmed)).not.toContain('deletes the records');
      expect(ran).toEqual([]);
      await c.close();
    } finally {
      rmSync(journalDir, { recursive: true, force: true });
    }
  });

  it('names preview where a removal’s lines name --preview, which the server tells the script it takes', async () => {
    const { run } = scripts(() => ({
      code: 3,
      stdout: '{}',
      stderr: 'delete them by hand, then run the removal again; --preview says what of it…\n',
    }));
    const c = client(run);
    await c.initialized();

    const removed = await c.call('run_remove', {
      module: 'forge',
      org: 'DEV',
      run: 'run.json',
      confirm: 'DEV',
    });

    expect(textOf(removed)).toContain(
      "--preview, named above, is this tool's preview: true: it says what the removal would do",
    );
    await c.close();
  });

  it('hands includeChanged, muteAutomation, leaveUndeletable and acceptStaging to the line of a removal, each only once asked', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    for (const module of ['seed', 'forge', 'sync']) {
      await c.call('run_remove', {
        module,
        org: 'DEV',
        run: 'run.json',
        confirm: 'DEV',
        includeChanged: true,
        acceptAutomation: true,
        muteAutomation: true,
        leaveUndeletable: true,
        acceptStaging: true,
      });
    }

    const line = [
      '--remove',
      'run.json',
      '--target',
      'DEV',
      '--include-changed',
      '--accept-automation',
      '--mute-automation',
      '--leave-undeletable',
      '--accept-staging',
      '--json',
    ];
    expect(ran).toEqual([
      { script: 'sandforge-seed', args: line },
      { script: 'sandforge-clone', args: line },
      { script: 'sandforge-sync', args: line },
    ]);
    await c.close();
  });

  it('hands maskingStores to the line of what gives values back, and refuses it where nothing does', async () => {
    const said =
      '  a masking left stopped is looked for in /home/dev/.sandforge/backups alone: one kept in ' +
      'another folder is told of the values given back with --masking-store <folder>\n';
    const { ran, run } = scripts(() => ({ stdout: '{}', stderr: said }));
    const c = client(run);
    await c.initialized();
    const run1 = 'em-20261113-101500-ab12';
    const maskingStores = ['one', '/srv/two words'];
    const named = ['--masking-store', 'one', '--masking-store', '/srv/two words'];
    const org = { org: 'DEV', confirm: 'DEV' };

    const removed = await c.call('run_remove', {
      ...org,
      module: 'sync',
      run: 'r1',
      maskingStores,
    });
    await c.call('checkpoint_rewind', { ...org, checkpoint: 'Before UAT', maskingStores });
    await c.call('checkpoint_undo', { ...org, checkpoint: 'Before UAT', maskingStores });
    await c.call('empty_undo', { ...org, run: run1, maskingStores });
    await c.call('empty_preview', { org: 'DEV', undo: run1, maskingStores });

    expect(ran.map(({ args }) => args)).toEqual([
      ['--remove', 'r1', '--target', 'DEV', ...named, '--json'],
      ['rewind', '--org', 'DEV', '--checkpoint', 'Before UAT', '--yes', ...named, '--json'],
      ['undo', '--org', 'DEV', '--checkpoint', 'Before UAT', '--yes', ...named, '--json'],
      ['--target', 'DEV', '--undo', run1, ...named, '--yes', '--json'],
      ['--target', 'DEV', '--undo', run1, ...named, '--dry-run', '--json'],
    ]);
    expect(textOf(removed)).toContain("--masking-store, named above, is this tool's maskingStores");
    for (const [tool, args] of [
      ['run_remove', { ...org, module: 'forge', run: 'r1', maskingStores }],
      ['empty_preview', { org: 'DEV', objects: ['Contact'], maskingStores }],
      ['checkpoint_rewind', { ...org, checkpoint: 'Before UAT', maskingStores: ['--yes'] }],
    ] as const) {
      const refused = await c.call(tool, args);
      expect(refused.isError, tool).toBe(true);
      expect(textOf(refused), tool).toContain('maskingStores');
    }
    expect(ran).toHaveLength(5);
    await c.close();
  });

  it("names the parameter each answer a removal's lines give stands for: the records changed since, the mute, what its user may not delete", async () => {
    // run_remove relayed these flags and took none of them: the person using
    // the agent was sent to a parameter the tool refused.
    const automation = {
      objectsRead: ['Account'],
      objects: [
        {
          objectApiName: 'Account',
          flows: [],
          triggers: [{ name: 'AccountCleanup', events: ['beforeDelete' as const] }],
        },
      ],
      unread: [],
    };
    const fires = removalAutomationRefusal(automation, 'DEV', {
      assign: [{ permission: 'Skip_Cleanup', permissionSet: 'Cleanup_Bypass', others: [] }],
      mayMute: true,
    });
    const answers: Array<Partial<CommandRun>> = [
      {
        code: 1,
        stderr: `${refusedLine({ code: 'AUTOMATION_NOT_ACCEPTED', message: fires ?? '' })}\n`,
      },
      {
        code: 1,
        stderr: `${refusedLine(undeletableRefusal([{ objectApiName: 'Account', records: 2 }], 'DEV'))}\n`,
      },
      {
        code: 1,
        stderr: `${refusedLine(stagingRefusal('DEV', 'removal'))}\n`,
      },
      {
        code: 0,
        stderr:
          'records changed since the run stay, as do those records added since depend on ' +
          '(--include-changed deletes them)\n',
      },
    ];
    const { run } = scripts(() => answers.shift() ?? {});
    const c = client(run);
    await c.initialized();
    const remove = (module: string) =>
      c.call('run_remove', { module, org: 'DEV', run: 'run.json', confirm: 'DEV' });

    const muted = textOf(await remove('seed'));
    const left = textOf(await remove('sync'));
    const staged = textOf(await remove('sync'));
    const changed = textOf(await remove('forge'));

    expect(muted).toContain('With --mute-automation, the removal assigns Cleanup_Bypass');
    expect(muted).toContain(
      "--mute-automation, named above, is this tool's muteAutomation: true. Give it only once " +
        'the person using you has accepted what it lets through.',
    );
    expect(muted).toContain(
      "--accept-automation, named above, is this tool's acceptAutomation: true.",
    );
    expect(left).toContain('run again with --leave-undeletable');
    expect(left).toContain(
      "--leave-undeletable, named above, is this tool's leaveUndeletable: true.",
    );
    expect(staged).toContain("--accept-staging, named above, is this tool's acceptStaging: true.");
    expect(changed).toContain(
      "--include-changed, named above, is this tool's includeChanged: true.",
    );
    await c.close();
  });

  it('hands muteAutomation to a seed and a clone as --mute-automation, a dry run as a write, and names it where their lines name the flag', async () => {
    // seed_run and clone_record relayed "--mute-automation keeps quiet ..."
    // and took no such parameter. A script asked to mute names the flag no
    // more, as a seed under it did not on the trap org: its lines say the
    // mute it plans, and the refusal it would have met without it is gone.
    const sends =
      'refused (EMAILS_NOT_ACCEPTED): DEV delivers every email its automation sends. ' +
      'Nothing was written. --mute-automation keeps quiet flow "Welcome Email" on Contact, ' +
      'which tests a bypass a permission set of DEV holds.\n';
    const muted =
      'mute: planned, the permission set(s) holding Welcome_Bypass for the user it writes as ' +
      'in DEV, for the run alone; nothing is assigned yet\n' +
      '  silenced: flow "Welcome Email" on Contact (bypass Welcome_Bypass)\n';
    const { ran, run } = scripts((_script, args) =>
      args.includes('--mute-automation')
        ? { code: 0, stdout: '{}', stderr: muted }
        : { code: 1, stderr: sends },
    );
    const c = client(run);
    await c.initialized();

    const seededMuted = await c.call('seed_run', {
      org: 'DEV',
      template: 'prebuilt-crm-starter',
      dryRun: true,
      muteAutomation: true,
    });
    const clonedMuted = await c.call('clone_record', {
      source: 'SRC',
      target: 'SB',
      recordId: '001000000000001AAA',
      dryRun: false,
      confirm: 'SB',
      muteAutomation: true,
    });
    const seeded = await c.call('seed_run', {
      org: 'DEV',
      template: 'prebuilt-crm-starter',
      dryRun: true,
    });
    const cloned = await c.call('clone_record', {
      source: 'SRC',
      target: 'SB',
      recordId: '001000000000001AAA',
      dryRun: false,
      confirm: 'SB',
    });

    expect(ran.map(({ args }) => args.includes('--mute-automation'))).toEqual([
      true,
      true,
      false,
      false,
    ]);
    for (const answered of [seededMuted, clonedMuted]) {
      expect(textOf(answered)).toContain('mute: planned, the permission set(s) holding');
      expect(textOf(answered)).not.toContain('named above');
    }
    for (const answered of [seeded, cloned]) {
      expect(textOf(answered)).toContain(
        "--mute-automation, named above, is this tool's muteAutomation: true.",
      );
    }
    await c.close();
  });

  it('hands store to the removal of a Sync run as its --store, names it where the line asks for it, and refuses it for any other module', async () => {
    // run_remove relayed "Give --store with the next removal" and took no store.
    const unsaid =
      'The run was of the saved configuration cfg-1, and its store was not given: its next delta ' +
      'run is not told what this removal deleted, and a later run may point a lookup at a record ' +
      'it deleted. Give --store with the next removal, or run the configuration full next time.\n';
    const { ran, run } = scripts(() => ({ stdout: '{}', stderr: unsaid }));
    const c = client(run);
    await c.initialized();

    const removed = await c.call('run_remove', {
      module: 'sync',
      org: 'DEV',
      run: 'run.json',
      confirm: 'DEV',
      store: 'configs/sync',
    });
    const seed = await c.call('run_remove', {
      module: 'seed',
      org: 'DEV',
      run: 'run.json',
      confirm: 'DEV',
      store: 'configs/sync',
    });

    expect(ran).toEqual([
      {
        script: 'sandforge-sync',
        args: ['--remove', 'run.json', '--target', 'DEV', '--store', 'configs/sync', '--json'],
      },
    ]);
    expect(textOf(removed)).toContain(
      "--store, named above, is this tool's store: the directory of the run's saved " +
        'configuration, as the person using you names it.',
    );
    expect(seed).toMatchObject({
      isError: true,
      structuredContent: { refusal: { code: 'ARGUMENTS' } },
    });
    expect(textOf(seed)).toContain('store goes with module "sync"');
    await c.close();
  });

  it("says what to write in the file where an environment's run asks for --accept-automation, which no env tool takes, and the line a person runs once the resource left it", async () => {
    const fires =
      'refused (AUTOMATION_NOT_ACCEPTED): SB runs automation on the records this removal ' +
      'deletes: Account: Apex trigger AccountCleanup (before delete). Nothing was deleted. Add ' +
      '--accept-automation to delete all the same, or turn that automation off in SB first.\n';
    const { run } = scripts(() => ({ code: 1, stderr: fires }));
    const c = client(run);
    await c.initialized();

    const destroyed = await c.call('env_destroy', {
      file: 'sandforge.yaml',
      org: 'SB',
      confirm: 'SB',
    });
    const applied = await c.call('env_apply', {
      file: 'sandforge.yaml',
      org: 'SB',
      confirm: 'SB',
    });
    const planned = await c.call('env_plan', { file: 'sandforge.yaml', org: 'SB' });

    for (const [answered, tool, act] of [
      [destroyed, 'env_destroy', 'destroy'],
      [applied, 'env_apply', 'apply'],
      [planned, 'env_plan', 'apply'],
    ] as const) {
      expect(textOf(answered)).toContain(
        `--accept-automation, named above, is no parameter of ${tool}: an environment's ` +
          "acceptance of automation is its file's. Write accept: { automation: true } on the " +
          'resource whose run it names, in the file, once the person using you has accepted ' +
          `what fires, then call ${tool} again. A resource that left the file has no place ` +
          'there to write it: for its run, the person runs, in a terminal, ',
      );
      expect(textOf(answered)).toContain(
        ` ${act} --file <file> --org <alias> --accept-automation, with the file and the org`,
      );
      expect(textOf(answered)).not.toContain("is this tool's acceptAutomation");
    }
    await c.close();
  });

  it('answers a script that could not be started with why', async () => {
    const c = client(() => Promise.reject(new Error('spawn ENOENT')));
    await c.initialized();

    const result = await c.call('checkpoint_list', { org: 'DEV' });

    expect(result).toMatchObject({ isError: true, structuredContent: { exitCode: 1 } });
    expect(textOf(result)).toContain('sandforge checkpoint could not be started: spawn ENOENT');
    await c.close();
  });

  it('tells each script it runs that its lines are relayed, so that what a removal says takes what it kept is what this reader can run', async () => {
    // run_remove takes no sweep: relayed as they were, "--sweep takes them
    // first" and "(--sweep-untied takes them)" named flags of no tool.
    const inherited = process.execArgv;
    process.execArgv = ['--import', 'tsx'];
    try {
      const run = toolRunner({ scriptPath: () => join(__dirname, 'testing', 'stopProbe.ts') });
      const ran = await run('sandforge-clone', ['exit'], new AbortController().signal);

      expect(JSON.parse(ran.stdout)).toMatchObject({ relayedBy: 'sandforge mcp' });
    } finally {
      process.execArgv = inherited;
    }
  }, 180_000);
});

describe('sandforge-mcp: a dry run whose run would be refused', () => {
  const RECORD = { source: 'SRC', target: 'SB', recordId: '001000000000001AAA' };
  const DRY = {
    wouldBeRefused: ['SB: what runs as it writes. Add --accept-automation once you accept it.'],
    wouldBeRefusedCodes: ['AUTOMATION_NOT_ACCEPTED'],
  };
  // A seed takes no acceptance of what fires as it writes, but of its emails.
  const MAILS = {
    wouldBeRefused: ['SB delivers every email. Add --accept-emails once you accept them.'],
    wouldBeRefusedCodes: ['EMAILS_NOT_ACCEPTED'],
  };
  const LISTED = {
    refusals: ['SB: what runs as it goes. Add --accept-automation once you accept it.'],
    refusalCodes: ['AUTOMATION_NOT_ACCEPTED'],
  };

  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['seed_run', { org: 'SB', template: 'prebuilt-crm-starter', dryRun: true }, MAILS],
    ['clone_record', { ...RECORD, dryRun: true }, { dryRun: true, ...DRY }],
    ['clone_org_plan', { source: 'SRC', target: 'SB' }, { dryRun: true, ...DRY }],
    ['run_remove', { module: 'sync', run: '/j/s1.ndjson', org: 'SB', preview: true }, LISTED],
    ['empty_preview', { org: 'SB', objects: ['Contact'] }, DRY],
    [
      'checkpoint_replay',
      { checkpoint: 'ck-20261113-091500-k3m9', target: 'SB', dryRun: true },
      LISTED,
    ],
  ])(
    'answers %s as the report it is, no error, with the parameter that lifts the refusal',
    async (tool, args, answer) => {
      // The command ends on 1, as its run would, and the client was told of
      // a failure of the tool: some stop there, the report unread.
      const { run } = scripts(() => ({
        code: 1,
        stdout: JSON.stringify(answer),
      }));
      const c = client(run);
      await c.initialized();

      const result = await c.call(tool, args);

      expect(result.isError, textOf(result)).toBe(false);
      expect(result.structuredContent).toMatchObject({ exitCode: 1, answer });
      expect(result.structuredContent).not.toHaveProperty('refused');
      expect(textOf(result)).toMatch(/^exit 1: .*would be/m);
      expect(textOf(result)).toMatch(
        /named above, is this tool's (?:acceptAutomation|acceptEmails): true\./,
      );
      await c.close();
    },
  );

  it('answers a seed whose every record the org would refuse as the report it is, and the seed itself as a failure', async () => {
    // Its dry run ends on 1 as the seed would, and nothing refuses that one
    // before it writes: the call said the tool had failed.
    const answer = {
      tool: 'sandforge-seed',
      dryRun: true,
      wouldCreate: 0,
      result: {
        status: 'failure',
        totalRecordsCreated: 0,
        objectResults: [
          {
            objectApiName: 'Contract',
            recordsCreated: 0,
            recordsFailed: 3,
            errors: Array.from(
              { length: 3 },
              () => 'REQUIRED_FIELD_MISSING: Required fields would stay empty: [AccountId]',
            ),
          },
        ],
      },
    };
    const { run } = scripts((_script, args) => ({
      code: 1,
      stdout: JSON.stringify({ ...answer, dryRun: args.includes('--dry-run') }),
    }));
    const c = client(run);
    await c.initialized();
    const seed = { org: 'SB', objects: [{ objectApiName: 'Contract', count: 3 }] };

    const dry = await c.call('seed_run', { ...seed, dryRun: true });
    const wrote = await c.call('seed_run', { ...seed, dryRun: false, confirm: 'SB' });
    await c.close();

    expect(dry).toMatchObject({ isError: false, structuredContent: { exitCode: 1, answer } });
    expect(dry.structuredContent).not.toHaveProperty('refused');
    expect(textOf(dry)).toMatch(/^exit 1: read through, nothing written: the run .* would fail/m);
    expect(textOf(dry)).not.toContain('could not start');
    expect(wrote.isError).toBe(true);
    expect(textOf(wrote)).toContain('did nothing but fail');
  });

  it('answers the estimate of a checkpoint that could not be taken as the report it is', async () => {
    const answer = { mode: 'all', refusal: { code: 'TOO_MANY_RECORDS', message: 'too many' } };
    const { run } = scripts(() => ({ code: 1, stdout: JSON.stringify(answer) }));
    const c = client(run);
    await c.initialized();

    const estimated = await c.call('checkpoint_take', { org: 'SB', estimate: true });
    const taken = await c.call('checkpoint_take', { org: 'SB' });

    expect(estimated).toMatchObject({ isError: false, structuredContent: { exitCode: 1, answer } });
    expect(taken.isError).toBe(true);
    await c.close();
  });

  it('stays an error of a dry run refused itself, of one that stopped on an error, and of the run', async () => {
    const answers = [
      { tool: 'sandforge-clone', exitCode: 1, refused: { code: 'ORG_UNKNOWN', message: 'no' } },
      { dryRun: true, ...DRY, error: { code: 'FAILED', message: 'the org did not answer' } },
      { ...DRY, refused: { code: 'AUTOMATION_NOT_ACCEPTED', message: 'no' } },
    ];
    let at = 0;
    const { run } = scripts(() => ({ code: 1, stdout: JSON.stringify(answers[at++]) }));
    const c = client(run);
    await c.initialized();

    const results = [
      await c.call('clone_record', { ...RECORD, dryRun: true }),
      await c.call('clone_record', { ...RECORD, dryRun: true }),
      await c.call('clone_record', { ...RECORD, dryRun: false, confirm: 'SB' }),
    ];

    expect(results.map((each) => each.isError)).toEqual([true, true, true]);
    await c.close();
  });

  it('offers no replay as it stands after a dry run it would be refused by', async () => {
    const plan = { perObject: [{ objectApiName: 'Account', toInsert: 3 }] };
    let refused = true;
    const { run } = scripts(() =>
      refused
        ? { code: 1, stdout: JSON.stringify({ plan, ...LISTED }) }
        : { stdout: JSON.stringify({ plan }) },
    );
    const c = client(run);
    await c.initialized();
    const asked = { checkpoint: 'ck-20261113-091500-k3m9', target: 'SB', dryRun: true };

    const stopped = await c.call('checkpoint_replay', asked);
    refused = false;
    const goes = await c.call('checkpoint_replay', asked);

    expect(textOf(stopped)).not.toContain('checkpoint_replay with the same parameters');
    expect(textOf(goes)).toContain('checkpoint_replay with the same parameters, dryRun: false');
    await c.close();
  });
});

describe('sandforge-mcp: emptying objects or an org', () => {
  it('runs the dry run with no confirm, the objects named or the whole org with its options, and the acceptances it would be run with', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    await c.call('empty_preview', { org: 'DEV', objects: ['Contact', 'Case'] });
    await c.call('empty_preview', {
      org: 'DEV',
      wholeOrg: true,
      excluded: ['Lead'],
      files: true,
      hardDelete: true,
      acceptNoUndo: true,
      acceptAutomation: true,
    });

    expect(ran).toEqual([
      {
        script: 'sandforge-empty',
        args: ['--target', 'DEV', '--objects', 'Contact,Case', '--dry-run', '--json'],
      },
      {
        script: 'sandforge-empty',
        args: [
          '--target',
          'DEV',
          '--org',
          '--exclude-object',
          'Lead',
          '--files',
          '--hard-delete',
          '--accept-no-undo',
          '--accept-automation',
          '--dry-run',
          '--json',
        ],
      },
    ]);
    await c.close();
  });

  it('runs a confirmed emptying, its resume and its undo with --yes, and refuses each without confirm', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    for (const [tool, args] of [
      ['empty_run', { org: 'DEV', objects: ['Contact'] }],
      ['empty_run', { org: 'DEV', resume: 'em-20261113-101500-ab12' }],
      ['empty_undo', { org: 'DEV', run: 'em-20261113-101500-ab12' }],
    ] as const) {
      const refused = await c.call(tool, args);
      expect(refused.structuredContent, tool).toMatchObject({ refusal: { code: 'CONFIRM' } });
    }
    expect(ran).toEqual([]);

    await c.call('empty_run', {
      org: 'DEV',
      objects: ['Contact'],
      checkpointFirst: true,
      muteAutomation: true,
      confirm: 'DEV',
    });
    await c.call('empty_run', { org: 'DEV', resume: 'em-20261113-101500-ab12', confirm: 'DEV' });
    await c.call('empty_undo', {
      org: 'DEV',
      run: 'em-20261113-101500-ab12',
      acceptEmails: true,
      confirm: 'DEV',
    });

    expect(ran).toEqual([
      {
        script: 'sandforge-empty',
        args: [
          '--target',
          'DEV',
          '--objects',
          'Contact',
          '--checkpoint-first',
          '--mute-automation',
          '--yes',
          '--json',
        ],
      },
      {
        script: 'sandforge-empty',
        args: ['--target', 'DEV', '--resume', 'em-20261113-101500-ab12', '--yes', '--json'],
      },
      {
        script: 'sandforge-empty',
        args: [
          '--target',
          'DEV',
          '--undo',
          'em-20261113-101500-ab12',
          '--accept-emails',
          '--yes',
          '--json',
        ],
      },
    ]);
    await c.close();
  });

  it('reads with no confirm what the undo of a run would bring back, and refuses it beside objects to empty', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();
    const undo = 'em-20261113-101500-ab12';

    await c.call('empty_preview', { org: 'DEV', undo });
    const both = await c.call('empty_preview', { org: 'DEV', undo, objects: ['Contact'] });
    const unconfirmed = await c.call('empty_undo', { org: 'DEV', run: undo });

    expect(ran.map((each) => each.args)).toEqual([
      ['--target', 'DEV', '--undo', undo, '--dry-run', '--json'],
    ]);
    expect(textOf(both)).toContain('give objects, wholeOrg or undo, one of them');
    expect(textOf(unconfirmed)).toContain('empty_preview with undo says what it would bring back');
    await c.close();
  });

  it('passes the acceptance of the people at work to a dry run, a run and a resume, and never to an undo', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    await c.call('empty_preview', { org: 'DEV', objects: ['Contact'], acceptPeopleActive: true });
    await c.call('empty_run', {
      org: 'DEV',
      objects: ['Contact'],
      acceptPeopleActive: true,
      confirm: 'DEV',
    });
    await c.call('empty_run', {
      org: 'DEV',
      resume: 'em-20261113-101500-ab12',
      acceptPeopleActive: true,
      confirm: 'DEV',
    });
    const undo = await c.call('empty_undo', {
      org: 'DEV',
      run: 'em-20261113-101500-ab12',
      acceptPeopleActive: true,
      confirm: 'DEV',
    });

    expect(ran.map((each) => each.args)).toEqual([
      ['--target', 'DEV', '--objects', 'Contact', '--accept-people-active', '--dry-run', '--json'],
      ['--target', 'DEV', '--objects', 'Contact', '--accept-people-active', '--yes', '--json'],
      [
        '--target',
        'DEV',
        '--resume',
        'em-20261113-101500-ab12',
        '--accept-people-active',
        '--yes',
        '--json',
      ],
    ]);
    expect(undo.isError).toBe(true);
    await c.close();
  });

  it('passes the answer to a sandbox marked Staging to a dry run, a run and a resume, never to an undo, and names it when one is refused', async () => {
    const { code, message } = stagingRefusal('UAT', 'emptying');
    let answer: Partial<CommandRun> = {
      code: 1,
      stdout: JSON.stringify({ refused: { code, message } }),
      stderr: `${message}\n`,
    };
    const { ran, run } = scripts(() => answer);
    const c = client(run);
    await c.initialized();
    const picked = { org: 'UAT', objects: ['Contact'] };
    const resumed = { org: 'UAT', resume: 'em-20261113-101500-ab12' };

    const refused = await c.call('empty_run', { ...picked, confirm: 'UAT' });
    answer = { stdout: '{}' };
    await c.call('empty_preview', { ...picked, acceptStaging: true });
    await c.call('empty_run', { ...picked, acceptStaging: true, confirm: 'UAT' });
    await c.call('empty_run', { ...resumed, acceptStaging: true, confirm: 'UAT' });
    const undo = await c.call('empty_undo', {
      org: 'UAT',
      run: resumed.resume,
      acceptStaging: true,
      confirm: 'UAT',
    });

    expect(textOf(refused)).toContain(
      "--accept-staging, named above, is this tool's acceptStaging: true. Give it only once the " +
        'person using you has accepted what it lets through.',
    );
    expect(ran.slice(1).map((each) => each.args)).toEqual([
      ['--target', 'UAT', '--objects', 'Contact', '--accept-staging', '--dry-run', '--json'],
      ['--target', 'UAT', '--objects', 'Contact', '--accept-staging', '--yes', '--json'],
      ['--target', 'UAT', '--resume', resumed.resume, '--accept-staging', '--yes', '--json'],
    ]);
    expect(undo.isError).toBe(true);
    await c.close();
  });

  it('refuses, before any script runs, both objects and the whole org, neither, and a run that is no emptying’s', async () => {
    const { ran, run } = scripts();
    const c = client(run);
    await c.initialized();

    for (const [tool, args] of [
      ['empty_preview', { org: 'DEV' }],
      ['empty_preview', { org: 'DEV', objects: ['Contact'], wholeOrg: true }],
      [
        'empty_run',
        { org: 'DEV', objects: ['Contact'], resume: 'em-20261113-101500-ab12', confirm: 'DEV' },
      ],
      ['empty_undo', { org: 'DEV', run: 'latest', confirm: 'DEV' }],
      ['empty_preview', { org: 'DEV', objects: ['Contact,Case'] }],
    ] as const) {
      const result = await c.call(tool, args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
    }
    expect(ran).toEqual([]);
    await c.close();
  });

  it('names the parameter a flag of its lines stands for, and the undo a run offers', async () => {
    const { run } = scripts(() => ({
      code: 0,
      stdout: JSON.stringify({
        result: { runId: 'em-20261113-101500-ab12', status: 'success', undo: { offered: true } },
      }),
      stderr:
        'sandforge-empty --target DEV --undo em-20261113-101500-ab12 --yes brings them back\n',
    }));
    const c = client(run);
    await c.initialized();

    const ran = await c.call('empty_run', { org: 'DEV', objects: ['Contact'], confirm: 'DEV' });
    expect(textOf(ran)).toContain('--undo, named above, is empty_undo');
    expect(textOf(ran)).toContain(
      'empty_undo with run "em-20261113-101500-ab12" brings back what it deleted',
    );

    const { run: refusing } = scripts(() => ({
      code: 1,
      stdout: JSON.stringify({ refused: { code: 'NO_UNDO' } }),
      stderr: 'refused (NO_UNDO): … (--accept-no-undo accepts it)\n',
    }));
    const d = client(refusing);
    await d.initialized();
    const refused = await d.call('empty_preview', { org: 'DEV', objects: ['Account', 'Case'] });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("--accept-no-undo, named above, is this tool's acceptNoUndo");
    expect(textOf(refused)).not.toContain('empty_undo with run');
    await c.close();
    await d.close();
  });
});

describe('sandforge-mcp: the environment tools', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("answers env_plan with the env script's own refusal of a file that does not validate, exit 2, before any org is reached", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-env-'));
    dirs.push(dir);
    const project = join(dir, 'project');
    mkdirSync(join(project, '.git'), { recursive: true });
    const file = join(project, 'sandforge.yaml');
    writeFileSync(file, 'version: 1\nname: Not A Name\nresources: {}\n');
    const reached: string[] = [];
    const ran: string[][] = [];
    // The env script's own main, its output read as a process's would be.
    const run: CommandRunner = async (script, args) => {
      if (script !== 'sandforge-env') throw new Error(`no ${script} here`);
      ran.push([...args]);
      return runInProcess(() =>
        envMain(['node', 'sandforge-env.ts', ...args], {
          reach: (alias) => {
            reached.push(alias);
            return Promise.reject(new Error('no org here'));
          },
          runner: () => Promise.reject(new Error('no script here')),
          journalDir: join(dir, 'journal'),
          locksDir: join(dir, 'locks'),
          onStop: () => () => undefined,
          cwd: project,
        }),
      );
    };
    const c = client(run);
    await c.initialized();

    const result = await c.call('env_plan', { file, org: 'SB' });

    expect(ran).toEqual([['plan', '--file', file, '--org', 'SB', '--json']]);
    expect(result).toMatchObject({
      isError: true,
      structuredContent: { exitCode: 2, answer: { refusal: { code: 'INVALID_FILE' } } },
    });
    expect(textOf(result)).toContain('does not validate');
    expect(reached).toEqual([]);
    await c.close();
  });

  it('says a plan that found drift is an answer, in its own words, not a partial run', async () => {
    const { run } = scripts(() => ({ code: 3, stdout: '{"env":"case-flow","actions":[]}' }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('env_plan', {
      file: 'sandforge.yaml',
      org: 'SB',
      failOnDrift: true,
    });

    expect(result).toMatchObject({ isError: false, structuredContent: { exitCode: 3 } });
    expect(textOf(result)).toContain(
      'exit 3: drift: the org no longer holds the environment as applied',
    );
    expect(textOf(result)).not.toContain('partial');
    await c.close();
  });

  it('names acceptNoState and includeChanged where the env script names their flags, and how an apply is taken back', async () => {
    const noState =
      'This machine keeps no state of case-flow on SB: records an earlier apply left there ' +
      'cannot be told from the org’s own. On a sandbox that lives on, apply asks ' +
      '--accept-no-state to go ahead: restore the journal directory of the apply before it, or ' +
      'give the flag. Nothing was written.\n';
    const answers: Array<Partial<CommandRun>> = [
      { code: 1, stdout: JSON.stringify({ refusal: { code: 'NO_STATE' } }), stderr: noState },
      { code: 0, stdout: '{"status":"success"}' },
      {
        code: 3,
        stdout: '{"status":"partial"}',
        stderr: '1 kept, changed since the apply: --include-changed deletes it\n',
      },
    ];
    const { run } = scripts(() => answers.shift() ?? {});
    const c = client(run);
    await c.initialized();

    const refused = await c.call('env_apply', {
      file: 'sandforge.yaml',
      org: 'SB',
      confirm: 'SB',
    });
    const applied = await c.call('env_apply', {
      file: 'sandforge.yaml',
      org: 'SB',
      confirm: 'SB',
      acceptNoState: true,
    });
    const left = await c.call('env_destroy', {
      file: 'sandforge.yaml',
      org: 'SB',
      confirm: 'SB',
    });

    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain(
      "--accept-no-state, named above, is this tool's acceptNoState: true.",
    );
    // A refusal is no apply: there is nothing to take back.
    expect(textOf(refused)).not.toContain('env_destroy');
    expect(applied.isError).toBe(false);
    expect(textOf(applied)).toContain(
      'env_destroy with file "sandforge.yaml" and org "SB" deletes this environment from the org.',
    );
    expect(left.isError).toBe(false);
    expect(textOf(left)).toContain(
      "--include-changed, named above, is this tool's includeChanged: true.",
    );
    await c.close();
  });

  it('hands acceptUserEmails to a plan and an apply as --accept-user-emails, never from acceptEmails nor it for acceptEmails, and names it where a users resource is refused for the emails', async () => {
    const refused =
      'apply would be refused: testers has Salesforce email 2 people (the confirmation of 2 ' +
      'addresses asked back), which only the line accepts: --accept-user-emails. Nothing was ' +
      'written.\n';
    const answers: Array<Partial<CommandRun>> = [
      {
        code: 0,
        stderr: 'emails to people: 2, which the line accepts with --accept-user-emails\n',
      },
      { code: 1, stderr: refused },
      { code: 0, stdout: '{"status":"success"}' },
      { code: 0, stdout: '{"status":"success"}' },
    ];
    const { ran, run } = scripts(() => answers.shift() ?? {});
    const c = client(run);
    await c.initialized();

    const planned = await c.call('env_plan', { file: 'sandforge.yaml', org: 'SB' });
    const apply = { file: 'sandforge.yaml', org: 'SB', confirm: 'SB' };
    const blocked = await c.call('env_apply', apply);
    await c.call('env_apply', { ...apply, acceptUserEmails: true });
    await c.call('env_apply', { ...apply, acceptEmails: true });
    const listed = await c.request('tools/list');

    for (const answered of [planned, blocked]) {
      expect(textOf(answered)).toContain(
        "--accept-user-emails, named above, is this tool's acceptUserEmails: true.",
      );
      expect(textOf(answered)).not.toContain("is this tool's acceptEmails");
    }
    expect(ran.map((each) => each.args)).toEqual([
      ['plan', '--file', 'sandforge.yaml', '--org', 'SB', '--json'],
      ['apply', '--file', 'sandforge.yaml', '--org', 'SB', '--yes', '--json'],
      [
        'apply',
        '--file',
        'sandforge.yaml',
        '--org',
        'SB',
        '--accept-user-emails',
        '--yes',
        '--json',
      ],
      ['apply', '--file', 'sandforge.yaml', '--org', 'SB', '--accept-emails', '--yes', '--json'],
    ]);
    const tools = listed.result?.tools as Array<{
      name: string;
      inputSchema: { properties: Record<string, { description?: string }> };
    }>;
    for (const name of ['env_plan', 'env_apply']) {
      const described = tools.find((t) => t.name === name)?.inputSchema.properties;
      expect(described?.['acceptUserEmails']?.description, name).toContain(
        'Only once the person using you has accepted that Salesforce emails these people.',
      );
    }
    // A destroy puts users back as they were, never an address: no email to accept.
    for (const name of ['env_destroy', 'env_audit']) {
      const described = tools.find((t) => t.name === name)?.inputSchema.properties;
      expect(described, name).toBeDefined();
      expect(described?.['acceptUserEmails'], name).toBeUndefined();
    }
    await c.close();
  });

  it('hands acceptStaging to a plan, an apply and a destroy as --accept-staging, and names it where a sandbox marked Staging refuses them', async () => {
    const refused = (act: 'apply' | 'destroy'): Partial<CommandRun> => {
      const { code, message } = stagingRefusal('SB', act);
      return { code: 1, stderr: `refused (${code}): ${message}\n` };
    };
    const answers = [refused('apply'), refused('apply'), refused('destroy')];
    const { ran, run } = scripts(() => answers.shift() ?? { code: 0, stdout: '{}' });
    const c = client(run);
    await c.initialized();
    const on = { file: 'sandforge.yaml', org: 'SB' };
    const line = ['--file', 'sandforge.yaml', '--org', 'SB'];

    for (const answered of [
      await c.call('env_plan', on),
      await c.call('env_apply', { ...on, confirm: 'SB' }),
      await c.call('env_destroy', { ...on, confirm: 'SB' }),
    ]) {
      expect(textOf(answered)).toContain(
        "--accept-staging, named above, is this tool's acceptStaging: true.",
      );
    }
    ran.length = 0;
    await c.call('env_plan', { ...on, acceptStaging: true });
    await c.call('env_apply', { ...on, confirm: 'SB', acceptStaging: true });
    await c.call('env_destroy', { ...on, confirm: 'SB', acceptStaging: true });

    expect(ran.map((each) => each.args)).toEqual([
      ['plan', ...line, '--accept-staging', '--json'],
      ['apply', ...line, '--accept-staging', '--yes', '--json'],
      ['destroy', ...line, '--accept-staging', '--yes', '--json'],
    ]);
    await c.close();
  });

  it('hands acceptOtherMasking to a plan and an apply as --accept-other-masking, and names it where a mask resource is refused for the masking under way', async () => {
    const refused =
      'refused (MASKING_UNDER_WAY): Another masking of SB is under way: run r-1, begun at ' +
      '2026-12-01T10:00:00.000Z by a VS Code window of this machine (process 42), has not ended. ' +
      'Nothing was written. Wait for it to end, or add --accept-other-masking to mask all the same.\n';
    const answers: Array<Partial<CommandRun>> = [
      { code: 1, stderr: refused },
      { code: 0, stdout: '{"status":"success"}' },
      { code: 0, stdout: '{"status":"success"}' },
    ];
    const { ran, run } = scripts(() => answers.shift() ?? {});
    const c = client(run);
    await c.initialized();

    const apply = { file: 'sandforge.yaml', org: 'SB', confirm: 'SB' };
    const blocked = await c.call('env_apply', apply);
    await c.call('env_plan', { file: 'sandforge.yaml', org: 'SB', acceptOtherMasking: true });
    await c.call('env_apply', { ...apply, acceptOtherMasking: true });
    await c.close();

    expect(textOf(blocked)).toContain('MASKING_UNDER_WAY');
    expect(textOf(blocked)).toContain(
      "--accept-other-masking, named above, is this tool's acceptOtherMasking: true.",
    );
    expect(ran.map((each) => each.args.includes('--accept-other-masking'))).toEqual([
      false,
      true,
      true,
    ]);
  });

  it('plans and applies with replace, replaceDrifted and acceptNoState, and names each where a plan’s drift or its refusal names its flag', async () => {
    // What a plan says of a resource drifted, and of an org this machine keeps no state of.
    const said =
      '  drifted  testers  User 2 set up\n' +
      '           its users changed since it was applied: jane.qa@acme.com.uat would be ' +
      'unfrozen. Left as they are: --replace testers or --replace-drifted sets them up again, ' +
      'converging from what the last run left\n' +
      'an apply now would be refused: This machine keeps no state of uat-testers on uat: ' +
      'records an earlier apply left there cannot be told from the org’s own, and would be ' +
      'created twice. On a sandbox that lives on, apply asks --accept-no-state to go ahead. ' +
      'Nothing was written.\n' +
      '  drifted  cloned  Account 1 in the org\n' +
      '           applied, but 1 record(s) of its earlier runs stay in SB with the personal data ' +
      'they were written with (Account 1). To take them back: sandforge env destroy --org SB ' +
      '--include-changed; then apply\n';
    const { ran, run } = scripts(() => ({ code: 3, stderr: said }));
    const c = client(run);
    await c.initialized();

    const planned = await c.call('env_plan', { file: 'sandforge.yaml', org: 'SB' });
    const applied = await c.call('env_apply', {
      file: 'sandforge.yaml',
      org: 'SB',
      confirm: 'SB',
    });
    await c.call('env_plan', {
      file: 'sandforge.yaml',
      org: 'SB',
      replace: ['testers'],
      replaceDrifted: true,
      acceptNoState: true,
    });
    await c.call('env_apply', {
      file: 'sandforge.yaml',
      org: 'SB',
      confirm: 'SB',
      replaceDrifted: true,
    });

    for (const [answered, tool] of [
      [planned, 'env_plan'],
      [applied, 'env_apply'],
    ] as const) {
      const text = textOf(answered);
      expect(text, tool).toContain("--replace, named above, is this tool's replace: ");
      expect(text, tool).toContain(
        "--replace-drifted, named above, is this tool's replaceDrifted: ",
      );
      expect(text, tool).toContain(
        "--accept-no-state, named above, is this tool's acceptNoState: true.",
      );
      expect(text, tool).toContain(
        "--include-changed, named above, is env_destroy's includeChanged. Give it only once the " +
          'person using you has agreed to it.',
      );
    }
    expect(ran.slice(2).map((each) => each.args)).toEqual([
      [
        'plan',
        '--file',
        'sandforge.yaml',
        '--org',
        'SB',
        '--replace',
        'testers',
        '--replace-drifted',
        '--accept-no-state',
        '--json',
      ],
      ['apply', '--file', 'sandforge.yaml', '--org', 'SB', '--replace-drifted', '--yes', '--json'],
    ]);
    // A destroy reads none of them: no parameter of env_destroy stands for one.
    const listed = await c.request('tools/list');
    const destroy = (
      listed.result?.tools as Array<{ name: string; inputSchema: { properties: object } }>
    ).find((tool) => tool.name === 'env_destroy')?.inputSchema.properties;
    expect(Object.keys(destroy ?? {})).toEqual([
      'file',
      'org',
      'confirm',
      'includeChanged',
      'acceptStaging',
    ]);
    await c.close();
  });

  it('audits with the file and the org, --save and --fail-on-findings only once asked, with no confirm, and reads exit 3 as findings, not a partial run', async () => {
    const answers: Array<Partial<CommandRun>> = [
      { code: 0, stdout: '{"findings":0}' },
      { code: 3, stdout: '{"findings":2}' },
    ];
    const { ran, run } = scripts(() => answers.shift() ?? {});
    const c = client(run);
    await c.initialized();

    const read = await c.call('env_audit', { file: 'sandforge.yaml', org: 'SB' });
    const failing = await c.call('env_audit', {
      file: 'sandforge.yaml',
      org: 'SB',
      save: true,
      failOnFindings: true,
    });
    // What env audit reads of its line and no tool gives it: an alias, an
    // acceptance, a confirm of a write it does not make.
    const refusals = [
      await c.call('env_audit', { file: 'sandforge.yaml', org: 'SB', confirm: 'SB' }),
      await c.call('env_audit', { file: 'sandforge.yaml', org: 'SB', alias: 'uat=UAT' }),
      await c.call('env_audit', { file: 'sandforge.yaml', org: 'SB', acceptEmails: true }),
      await c.call('env_audit', { org: 'SB' }),
    ];

    expect(ran).toEqual([
      {
        script: 'sandforge-env',
        args: ['audit', '--file', 'sandforge.yaml', '--org', 'SB', '--json'],
      },
      {
        script: 'sandforge-env',
        args: [
          'audit',
          '--file',
          'sandforge.yaml',
          '--org',
          'SB',
          '--save',
          '--fail-on-findings',
          '--json',
        ],
      },
    ]);
    expect(read).toMatchObject({ isError: false, structuredContent: { exitCode: 0 } });
    expect(failing).toMatchObject({ isError: false, structuredContent: { exitCode: 3 } });
    expect(textOf(failing)).toContain(
      'exit 3: findings: a job gone or run as a user who can no longer run it, an endpoint ' +
        'that names production, or a deliverability open to all email, each said above',
    );
    expect(textOf(failing)).not.toContain('partial');
    for (const result of refusals) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
    }
    await c.close();
  });

  it('names env_audit’s save where an audit or an apply’s audits say to keep the jobs with --save', async () => {
    const keep =
      '  before the next refresh, keep one: ' +
      `${commandOf('env')} audit --file sandforge.yaml --org SB --save\n`;
    const { run } = scripts(() => ({ code: 0, stderr: keep }));
    const c = client(run);
    await c.initialized();

    const audited = await c.call('env_audit', { file: 'sandforge.yaml', org: 'SB' });
    const applied = await c.call('env_apply', {
      file: 'sandforge.yaml',
      org: 'SB',
      confirm: 'SB',
    });

    const saves =
      'it keeps the scheduled jobs read on this machine, to compare with after the next refresh.';
    expect(textOf(audited)).toContain(`--save, named above, is this tool's save: ${saves}`);
    expect(textOf(applied)).toContain(
      `--save, named above, is env_audit's save, with the same file and org: ${saves}`,
    );
    await c.close();
  });
});

describe('sandforge-mcp: the verification of a masking', () => {
  const LEFT_ID = '003000000000001AAA';
  const verification = {
    verificationId: 'v-1',
    backupId: 'run-1-snapshot',
    from: 'snapshot',
    org: { name: 'UAT', type: 'Sandbox' },
    template: { name: 'GDPR Standard' },
    rules: [{ objectApiName: 'Contact', fieldApiName: 'Email', method: 'fake' }],
    objects: [
      {
        objectApiName: 'Contact',
        kept: 2,
        verified: 2,
        gone: 0,
        notRead: 0,
        textFields: 3,
        fields: [
          {
            fieldApiName: 'Email',
            method: 'fake',
            compared: 2,
            left: 1,
            asItsRuleWrites: 0,
            leftIds: [LEFT_ID],
          },
        ],
        elsewhere: [],
      },
    ],
    totals: {
      kept: 2,
      verified: 2,
      valuesLeft: 1,
      foundElsewhere: 0,
      gone: 0,
      notRead: 0,
      notKept: 0,
      historyLeft: 0,
    },
    reads: { requests: 2, maxRequests: 1000, stoppedAtBound: false, durationMs: 400 },
    verdict: 'left',
    verifiedAt: '2026-12-02T08:00:00.000Z',
    history: null,
  };

  it('reads a masking again with no confirm, and answers its attestation and the lines a person reads, naming no record', async () => {
    const { ran, run } = scripts(() => ({
      code: 1,
      stdout: JSON.stringify({ tool: 'sandforge-dataops', command: 'verify', verification }),
      stderr: `    Email: 1 value(s) left of 2 compared — ${LEFT_ID}\n`,
    }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('dataops_verify', { org: 'UAT', backup: 'run-1-snapshot' });
    await c.call('dataops_verify', {
      org: 'UAT',
      backup: 'set-1',
      store: '/j/env/00Dxx0000001gPL/uat/dataops/customers',
      maxRequests: 50,
    });
    const refused = await c.call('dataops_verify', {
      org: 'UAT',
      backup: '--restore',
      confirm: 'UAT',
    });

    expect(ran).toEqual([
      {
        script: 'sandforge-dataops',
        args: ['verify', '--org', 'UAT', '--backup', 'run-1-snapshot', '--json'],
      },
      {
        script: 'sandforge-dataops',
        args: [
          'verify',
          '--org',
          'UAT',
          '--backup',
          'set-1',
          '--store',
          '/j/env/00Dxx0000001gPL/uat/dataops/customers',
          '--max-requests',
          '50',
          '--json',
        ],
      },
    ]);
    // Values left are what it found, not an error of the tool.
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({
      exitCode: 1,
      answer: {
        command: 'verify',
        verdict: 'left',
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        attestation: { verdict: 'left', totals: { valuesLeft: 1 } },
      },
    });
    expect(textOf(result)).toContain('    Email: 1 value(s) left of 2 compared');
    expect(JSON.stringify(result)).not.toContain(LEFT_ID);
    expect(refused.isError).toBe(true);
    await c.close();
  });

  it('says a refusal of the verification as the script said it', async () => {
    const { run } = scripts(() => ({
      code: 1,
      stdout: '',
      stderr: 'verify refused (BACKUP_NOT_FOUND): no backup run-9-snapshot of UAT here\n',
    }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('dataops_verify', { org: 'UAT', backup: 'run-9-snapshot' });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('verify refused (BACKUP_NOT_FOUND)');
    await c.close();
  });

  it('says of the maskings a verification lists beside its own that some may go on elsewhere', async () => {
    const c = client();
    await c.initialized();
    const listed = await c.request('tools/list');
    const verify = (listed.result?.tools as Array<{ name: string; description: string }>).find(
      (tool) => tool.name === 'dataops_verify',
    );
    expect(verify?.description).toContain(
      "the org's maskings that stopped before their end, or go on elsewhere (goesOn): what they " +
        'have not masked keeps its values, unless another has gone over it since',
    );
    await c.close();
  });
});

describe('sandforge-mcp: the environment tools against the env script’s own line', () => {
  /** What the env script reads of a line, or the words it refused it with. */
  function envRead(line: readonly string[]): EnvCliArgs | string {
    const said: string[] = [];
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      said.push(String(chunk));
      return true;
    });
    try {
      return envParseArgs(['node', 'sandforge-env.ts', ...line], '/work');
    } catch (err: unknown) {
      return said.join('') || String(err);
    } finally {
      exit.mockRestore();
      stderr.mockRestore();
    }
  }

  /** A value of each parameter that is no switch, as a call gives it. */
  const GIVEN: Readonly<Record<string, unknown>> = {
    file: 'sandforge.yaml',
    org: 'SB',
    confirm: 'SB',
    replace: ['accounts'],
  };

  /** The tools that run the env script, each with its parameters as tools/list gives them. */
  async function envTools() {
    const { ran, run } = scripts();
    const c = client(run);
    await c.initialized();
    const tools: Array<{
      name: string;
      served: (typeof TOOLS)[number];
      properties: Record<string, { type?: string }>;
      required: string[];
      lineOf: (args: Record<string, unknown>) => Promise<string[]>;
    }> = [];
    for (const served of TOOLS) {
      const schema = served.definition.inputSchema as {
        properties: Record<string, { type?: string }>;
        required?: string[];
      };
      if (!('file' in schema.properties) || !('org' in schema.properties)) continue;
      const lineOf = async (args: Record<string, unknown>): Promise<string[]> => {
        const before = ran.length;
        const result = await c.call(served.definition.name, args);
        expect(result.structuredContent, served.definition.name).not.toHaveProperty('refusal');
        expect(ran.slice(before), served.definition.name).toHaveLength(1);
        const [one] = ran.slice(before);
        expect(one?.script, served.definition.name).toBe('sandforge-env');
        return one?.args ?? [];
      };
      tools.push({
        name: served.definition.name,
        served,
        properties: schema.properties,
        required: schema.required ?? [],
        lineOf,
      });
    }
    return { tools, close: () => c.close() };
  }

  it('runs each environment tool’s line as the env script reads it: every parameter read as its field of the same name, and no flag the call did not ask', async () => {
    const { tools, close } = await envTools();
    // Positive control: the four tools that run sandforge env, each a verb of its own.
    expect(tools.map((t) => t.name)).toEqual(['env_plan', 'env_apply', 'env_destroy', 'env_audit']);

    for (const { name, properties, required, lineOf } of tools) {
      const base = Object.fromEntries(
        ['file', 'org', ...('confirm' in properties ? ['confirm'] : [])].map((key) => [
          key,
          GIVEN[key],
        ]),
      );
      expect(required, name).toEqual(['file', 'org']);
      const line0 = await lineOf(base);
      const read0 = envRead(line0);
      if (typeof read0 === 'string') throw new Error(`${name}: ${line0.join(' ')}: ${read0}`);
      expect(read0.command, name).toBe(line0[0]);
      expect(read0, name).toMatchObject({ org: 'SB', fileGiven: true, json: true });
      // No flag the call did not ask: the file, the org, the answer as JSON, and the
      // --yes a confirmed write gives a script that would ask.
      expect(
        line0.filter((word) => word.startsWith('--')),
        name,
      ).toEqual(['--file', '--org', ...(line0.includes('--yes') ? ['--yes'] : []), '--json']);
      expect(line0.includes('--yes'), name).toBe('confirm' in properties);

      for (const [parameter, schema] of Object.entries(properties)) {
        if (parameter in base) continue;
        const value = schema.type === 'boolean' ? true : GIVEN[parameter];
        if (value === undefined) {
          throw new Error(`${name}.${parameter}: give this test a value of it`);
        }
        const line = await lineOf({ ...base, [parameter]: value });
        const read = envRead(line);
        if (typeof read === 'string') {
          throw new Error(`${name}.${parameter}: ${line.join(' ')}: ${read}`);
        }
        const changed = (Object.keys(read) as Array<keyof EnvCliArgs>).filter(
          (key) => JSON.stringify(read[key]) !== JSON.stringify(read0[key]),
        );
        expect(changed, `${name}.${parameter}`).toEqual([parameter]);
        expect(
          line.filter((word) => word.startsWith('--') && !line0.includes(word)),
          `${name}.${parameter}`,
        ).toHaveLength(1);
      }
    }
    await close();
  });

  it('names as a parameter of a tool only a flag that parameter puts on its line', async () => {
    const { tools, close } = await envTools();

    for (const { name, served, properties, lineOf } of tools) {
      const base = {
        file: 'sandforge.yaml',
        org: 'SB',
        ...('confirm' in properties ? { confirm: 'SB' } : {}),
      };
      for (const [flag, parameter] of Object.entries(served.flags)) {
        expect(Object.keys(properties), `${name}: ${flag}`).toContain(parameter);
        const line = await lineOf({ ...base, [parameter]: true });
        expect(line, `${name}: ${flag}`).toContain(flag);
      }
    }
    // Negative control: a destroy reads no acceptance of the emails to people.
    expect(envRead(['destroy', '--file', 'f.yaml', '--org', 'SB', '--accept-user-emails'])).toEqual(
      expect.stringContaining('--accept-user-emails'),
    );
    await close();
  });
});

describe('sandforge-mcp: stopping', () => {
  /** A script that runs until it is stopped, and ends as Ctrl-C ends it. */
  function stoppable() {
    const signals: AbortSignal[] = [];
    const run: CommandRunner = (_script, _args, signal) =>
      new Promise((resolve) => {
        signals.push(signal);
        signal.addEventListener('abort', () =>
          resolve({ code: 130, stdout: '', stderr: 'interrupted\n' }),
        );
      });
    return { signals, run };
  }

  it('stops a call the client cancels as Ctrl-C stops its script, and answers nothing for it', async () => {
    const { signals, run } = stoppable();
    const c = client(run);
    await c.initialized();

    c.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'take',
        method: 'tools/call',
        params: { name: 'checkpoint_take', arguments: { org: 'DEV' } },
      }),
    );
    await expect.poll(() => signals.length).toBe(1);
    c.write(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/cancelled',
        params: { requestId: 'take', reason: 'the user stopped it' },
      }),
    );
    await expect.poll(() => signals[0]?.aborted).toBe(true);
    const pinged = await c.request('ping');

    expect(pinged.result).toEqual({});
    expect(c.received.some((m) => m.id === 'take')).toBe(false);
    await c.close();
    expect(c.received.some((m) => m.id === 'take')).toBe(false);
  });

  it('stops the calls under way once its input ends, answers them, and is done once they are', async () => {
    const { signals, run } = stoppable();
    const c = client(run);
    await c.initialized();

    c.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'rewind',
        method: 'tools/call',
        params: {
          name: 'checkpoint_rewind',
          arguments: { org: 'DEV', checkpoint: 'baseline', confirm: 'DEV' },
        },
      }),
    );
    await expect.poll(() => signals.length).toBe(1);
    await c.close();

    expect(signals[0]?.aborted).toBe(true);
    const answer = c.received.find((m) => m.id === 'rewind');
    expect((answer?.result as unknown as CallResult | undefined)?.structuredContent).toEqual({
      exitCode: 130,
    });
  });
});

describe('claimStdout', () => {
  it('keeps stdout for the protocol: whatever else writes there lands on stderr', () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const send = claimStdout(stdout, stderr);

    stdout.write('a stray line\n');
    send('{"jsonrpc":"2.0","id":1,"result":{}}');

    expect(String(stdout.read())).toBe('{"jsonrpc":"2.0","id":1,"result":{}}\n');
    expect(String(stderr.read())).toBe('a stray line\n');
  });
});

describe('commandText', () => {
  const file = 'C:\\Users\\dev one\\nightly.sandforge-pipeline.json';

  /** The line of a pipeline's run, as if on `platform`. */
  function lineOn(platform: NodeJS.Platform): string {
    const real = process.platform;
    Object.defineProperty(process, 'platform', { value: platform });
    try {
      return commandText('sandforge-pipeline', ['run', '--file', file, '--var', 'env=uat 2']);
    } finally {
      Object.defineProperty(process, 'platform', { value: real });
    }
  }

  it('quotes a word in double quotes on Windows, which cmd.exe reads whole where it keeps single quotes in the word', () => {
    expect(lineOn('win32')).toBe(
      'pnpm exec tsx packages/extension/cli/sandforge-pipeline.ts run --file ' +
        `"${file}" --var "env=uat 2"`,
    );
  });

  it('quotes a word in single quotes elsewhere, as a POSIX shell reads it', () => {
    expect(lineOn('linux')).toBe(
      'pnpm exec tsx packages/extension/cli/sandforge-pipeline.ts run --file ' +
        `'${file}' --var 'env=uat 2'`,
    );
  });
});

describe('sandforge-mcp over the pipes of a process of its own', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it('answers initialize, lists its tools, refuses a rewind without confirm and runs the checkpoint script for a list, nothing but messages on stdout', async () => {
    const home = mkdtempSync(join(tmpdir(), 'sandforge-mcp-'));
    dirs.push(home);
    const tsx = createRequire(join(__dirname, 'sandforge-mcp.ts')).resolve('tsx/cli');
    const server = spawn(process.execPath, [tsx, join(__dirname, 'sandforge-mcp.ts')], {
      // A home and a store of the test's own: the list reads them, and nothing else.
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        SANDFORGE_JOURNAL_DIR: join(home, 'journal'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines: string[] = [];
    const waiting = new Map<number, (message: Message) => void>();
    createInterface({ input: server.stdout }).on('line', (line) => {
      lines.push(line);
      const message = JSON.parse(line) as Message;
      if (typeof message.id === 'number') waiting.get(message.id)?.(message);
    });
    let stderr = '';
    server.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const exited = new Promise<number | null>((resolve) => server.on('close', resolve));
    const request = (id: number, method: string, params: unknown): Promise<Message> =>
      new Promise((resolve) => {
        waiting.set(id, resolve);
        server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });

    const initialized = await request(1, 'initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    server.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
    );
    const listed = await request(2, 'tools/list', {});
    const rewind = await request(3, 'tools/call', {
      name: 'checkpoint_rewind',
      arguments: { org: 'DEV', checkpoint: 'baseline' },
    });
    const list = await request(4, 'tools/call', {
      name: 'checkpoint_list',
      arguments: { org: 'DEV' },
    });
    server.stdin.end();

    expect(await exited, stderr).toBe(0);
    expect(initialized.result?.protocolVersion).toBe('2025-11-25');
    expect((listed.result?.tools as Array<{ name: string }>).map((t) => t.name)).toEqual(
      TOOLS.map((t) => t.definition.name),
    );
    expect(rewind.result).toMatchObject({
      isError: true,
      structuredContent: { refusal: { code: 'CONFIRM' } },
    });
    expect(list.result, stderr).toMatchObject({
      isError: false,
      structuredContent: { exitCode: 0, answer: [], replays: [] },
    });
    // Asked of DEV, over a store that keeps none: of DEV, where another may be kept.
    expect(textOf(list.result as unknown as CallResult)).toContain(
      'No checkpoint of DEV is kept in',
    );
    expect(textOf(list.result as unknown as CallResult)).toContain('One kept in another folder');
    expect(textOf(list.result as unknown as CallResult)).toContain(
      'No replay into DEV is kept on this machine.',
    );
    expect(lines).toHaveLength(4);
    for (const line of lines) expect(JSON.parse(line)).toMatchObject({ jsonrpc: '2.0' });
    // Its own lines, and the script's, on stderr.
    expect(stderr).toContain('sandforge mcp: 29 tools on stdio');
    expect(stderr).toContain('No checkpoint of DEV is kept in');
  });
});

describe('sandforge-mcp: a seed fitted to the storage', () => {
  it('hands fit and its bound to the seed’s line, a dry run as a write', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    await c.call('seed_run', {
      org: 'DEV',
      template: 'prebuilt-sales-cloud-starter',
      dryRun: true,
      fit: 'share',
      fitWithinMB: 2.5,
    });
    await c.call('seed_run', {
      org: 'DEV',
      template: 'prebuilt-sales-cloud-starter',
      dryRun: false,
      fit: 'share',
      confirm: 'DEV',
    });

    expect(ran).toEqual([
      {
        script: 'sandforge-seed',
        args: [
          '--target',
          'DEV',
          '--template',
          'prebuilt-sales-cloud-starter',
          '--dry-run',
          '--fit',
          'share',
          '--fit-within',
          '2.5',
          '--json',
        ],
      },
      {
        script: 'sandforge-seed',
        args: [
          '--target',
          'DEV',
          '--template',
          'prebuilt-sales-cloud-starter',
          '--fit',
          'share',
          '--json',
        ],
      },
    ]);
    await c.close();
  });

  it('refuses a bound with no fit, and a fit that is not by share, before any script runs', async () => {
    const { ran, run } = scripts();
    const c = client(run);
    await c.initialized();

    const refusals = [
      await c.call('seed_run', {
        org: 'DEV',
        template: 'prebuilt-sales-cloud-starter',
        dryRun: true,
        fitWithinMB: 2,
      }),
      await c.call('seed_run', {
        org: 'DEV',
        template: 'prebuilt-sales-cloud-starter',
        dryRun: true,
        fit: 'caps',
      }),
      await c.call('seed_run', {
        org: 'DEV',
        template: 'prebuilt-sales-cloud-starter',
        dryRun: true,
        fit: 'share',
        fitWithinMB: 0,
      }),
    ];

    for (const result of refusals) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
    }
    expect(textOf(refusals[0] as CallResult)).toContain('fitWithinMB goes with fit: "share"');
    expect(ran).toEqual([]);
    await c.close();
  });
});

describe('sandforge-mcp: a scenario pack of an Agentforce agent', () => {
  it('hands the pack and its seed to the seed’s line as --scenario takes them, a dry run as a write', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    await c.call('seed_run', { org: 'DEV', scenario: 'broadband-support', dryRun: true });
    await c.call('seed_run', {
      org: 'DEV',
      scenario: 'packs/clinic.sandforge-scenario.json',
      scenarioSeed: 3,
      dryRun: false,
      confirm: 'DEV',
    });

    expect(ran).toEqual([
      {
        script: 'sandforge-seed',
        args: ['--target', 'DEV', '--scenario', 'broadband-support', '--dry-run', '--json'],
      },
      {
        script: 'sandforge-seed',
        args: [
          '--target',
          'DEV',
          '--scenario',
          'packs/clinic.sandforge-scenario.json',
          '--scenario-seed',
          '3',
          '--json',
        ],
      },
    ]);
    await c.close();
  });

  it('names every pack SandForge ships under scenario, and says the second run of one in an org takes another seed', async () => {
    const c = client();
    await c.initialized();

    const listed = await c.request('tools/list');
    const seed = (
      listed.result?.tools as Array<{
        name: string;
        description: string;
        inputSchema: { properties: Record<string, { description?: string }> };
      }>
    ).find((tool) => tool.name === 'seed_run');

    // Positive control: SandForge ships packs to name.
    expect(BUILT_IN_SCENARIO_PACKS.length).toBeGreaterThan(0);
    for (const pack of BUILT_IN_SCENARIO_PACKS) {
      expect(seed?.inputSchema.properties.scenario?.description).toContain(`"${pack.id}"`);
    }
    expect(seed?.inputSchema.properties.scenarioSeed?.description).toContain(
      'a second run of the same pack in one org takes another seed',
    );
    expect(seed?.description).toContain('scenario');
    await c.close();
  });

  it('refuses a pack beside a template or objects, a seed with no pack, and a pack read as a flag, before any script runs', async () => {
    const { ran, run } = scripts();
    const c = client(run);
    await c.initialized();

    const refusals = [
      await c.call('seed_run', {
        org: 'DEV',
        scenario: 'retail-orders',
        template: 'prebuilt-crm-starter',
        dryRun: true,
      }),
      await c.call('seed_run', {
        org: 'DEV',
        scenario: 'retail-orders',
        objects: [{ objectApiName: 'Account', count: 5 }],
        dryRun: true,
      }),
      await c.call('seed_run', {
        org: 'DEV',
        template: 'prebuilt-crm-starter',
        scenarioSeed: 2,
        dryRun: true,
      }),
      await c.call('seed_run', { org: 'DEV', scenario: '--dry-run', dryRun: true }),
      await c.call('seed_run', {
        org: 'DEV',
        scenario: 'retail-orders',
        scenarioSeed: -1,
        dryRun: true,
      }),
    ];

    for (const result of refusals) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
    }
    expect(textOf(refusals[0] as CallResult)).toContain(
      'scenario goes alone: the pack names its records and their links',
    );
    expect(textOf(refusals[1] as CallResult)).toContain(
      'scenario goes alone: the pack names its records and their links',
    );
    expect(textOf(refusals[2] as CallResult)).toContain('scenarioSeed goes with scenario');
    expect(ran).toEqual([]);
    await c.close();
  });
});

describe('sandforge-mcp: a checkpoint before a run', () => {
  const CHECKPOINT = 'ck-20261101-110000-c3d4';

  it('hands checkpointFirst, its days and what it leaves out to the line of a seed and of a clone, a dry run as a write', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    await c.call('seed_run', {
      org: 'DEV',
      template: 'prebuilt-crm-starter',
      dryRun: true,
      checkpointFirst: {},
    });
    await c.call('seed_run', {
      org: 'DEV',
      template: 'prebuilt-crm-starter',
      dryRun: false,
      confirm: 'DEV',
      checkpointFirst: { keepDays: 0, excluded: ['Task', 'Event'] },
    });
    await c.call('clone_record', {
      source: 'SRC',
      target: 'SB',
      recordId: '001000000000001AAA',
      dryRun: false,
      confirm: 'SB',
      checkpointFirst: { keepDays: 30 },
    });

    expect(ran.map(({ args }) => args.slice(args.indexOf('--checkpoint-first')))).toEqual([
      ['--checkpoint-first', '--json'],
      [
        '--checkpoint-first',
        '--checkpoint-keep-days',
        '0',
        '--checkpoint-exclude-object',
        'Task',
        '--checkpoint-exclude-object',
        'Event',
        '--json',
      ],
      ['--checkpoint-first', '--checkpoint-keep-days', '30', '--json'],
    ]);
    await c.close();
  });

  it('leaves the option off the line unless it is asked', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    await c.call('seed_run', { org: 'DEV', template: 'prebuilt-crm-starter', dryRun: true });

    expect(ran[0]?.args.join(' ')).not.toContain('--checkpoint');
    await c.close();
  });

  it('refuses days past what a checkpoint is kept, a name that is no object, and any other key, before any script runs', async () => {
    const { ran, run } = scripts();
    const c = client(run);
    await c.initialized();
    const seed = { org: 'DEV', template: 'prebuilt-crm-starter', dryRun: true };

    const refusals = [
      await c.call('seed_run', { ...seed, checkpointFirst: { keepDays: 3651 } }),
      await c.call('seed_run', { ...seed, checkpointFirst: { keepDays: 1.5 } }),
      await c.call('seed_run', { ...seed, checkpointFirst: { excluded: ['--dry-run'] } }),
      await c.call('seed_run', { ...seed, checkpointFirst: { excluded: [] } }),
      await c.call('seed_run', { ...seed, checkpointFirst: { keep: 3 } }),
      await c.call('seed_run', { ...seed, checkpointFirst: true }),
    ];

    for (const result of refusals) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
    }
    expect(ran).toEqual([]);
    await c.close();
  });

  it('says how to rewind to the checkpoint a run kept, from its answer, and of no other', async () => {
    const answers: Array<Record<string, unknown>> = [
      { checkpoint: { state: 'taken', checkpointId: CHECKPOINT } },
      { checkpoint: { state: 'deleted', deleted: 'nothingWritten' } },
      {},
    ];
    const { run } = scripts(() => ({ stdout: JSON.stringify(answers.shift()) }));
    const c = client(run);
    await c.initialized();
    const clone = {
      source: 'SRC',
      target: 'SB',
      recordId: '001000000000001AAA',
      dryRun: false,
      confirm: 'SB',
    };

    const kept = await c.call('clone_record', clone);
    const deleted = await c.call('clone_record', clone);
    const none = await c.call('clone_record', clone);

    expect(textOf(kept)).toContain(`checkpoint_rewind with checkpoint "${CHECKPOINT}" returns`);
    expect(textOf(deleted)).not.toContain('checkpoint_rewind with');
    expect(textOf(none)).not.toContain('checkpoint_rewind with');
    await c.close();
  });

  it('says which parameters of checkpoint_rewind that rewind needs, and what each accepts, never as parameters of the run', async () => {
    // The clone's own lines name the flags of `sandforge checkpoint rewind`,
    // which no parameter of clone_record is.
    const taken = {
      state: 'taken' as const,
      checkpointId: CHECKPOINT,
      undoCannot: [{ objectApiName: 'Case', when: 'beforeParent' as const, fields: ['ContactId'] }],
      staging: true as const,
    };
    const { run } = scripts(() => ({
      stdout: JSON.stringify({ checkpoint: taken }),
      stderr: rewindAsksLines(taken, 'SB').join('\n'),
    }));
    const c = client(run);
    await c.initialized();

    const text = textOf(
      await c.call('clone_record', {
        source: 'SRC',
        target: 'SB',
        recordId: '001000000000001AAA',
        dryRun: false,
        confirm: 'SB',
      }),
    );

    expect(text).toContain(
      'It is refused without acceptNoUndo: true when it deletes records an undo could not bring ' +
        'back: Case records whose ContactId names a record it deletes too. Give it only once the ' +
        'person using you has accepted that an undo leaves them deleted.',
    );
    expect(text).toContain('it is refused without acceptStaging: true');
    expect(text).not.toMatch(/--accept-(no-undo|staging), named above/);
    await c.close();
  });

  it('says nothing of a rewind after a seed’s dry run, which took no checkpoint', async () => {
    const { run } = scripts(() => ({
      stdout: JSON.stringify({ checkpoint: { state: 'planned' } }),
    }));
    const c = client(run);
    await c.initialized();

    const dry = await c.call('seed_run', {
      org: 'DEV',
      template: 'prebuilt-crm-starter',
      dryRun: true,
      checkpointFirst: {},
    });

    expect(textOf(dry)).not.toContain('checkpoint_rewind with');
    await c.close();
  });
});

describe('sandforge-mcp: what the tools reach', () => {
  it('takes a checkpoint under the limit asked, as --max-total, up to a million records', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    await c.call('checkpoint_take', { org: 'DEV', estimate: true, maxTotal: 750_000 });
    for (const maxTotal of [0, 1_000_001, 1.5]) {
      const refused = await c.call('checkpoint_take', { org: 'DEV', maxTotal });
      expect(refused.isError, String(maxTotal)).toBe(true);
    }

    expect(ran).toEqual([
      {
        script: 'sandforge-checkpoint',
        args: ['take', '--org', 'DEV', '--max-total', '750000', '--estimate', '--json'],
      },
    ]);
    await c.close();
  });

  it('tells the model what no tool does — a clone of tables, Compare, Backup — and the command that does it', async () => {
    const c = client();
    const answer = await c.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    const said = String(answer.result?.instructions);

    for (const command of [
      'pnpm exec tsx packages/extension/cli/sandforge-clone.ts --object',
      'pnpm exec tsx packages/extension/cli/sandforge-compare.ts',
      'pnpm exec tsx packages/extension/cli/sandforge-backup.ts',
    ]) {
      expect(said).toContain(command);
    }
    expect(said).toContain('sandforge.yaml');
    await c.close();
  });

  it('tells the model how a clone of the whole org goes — a plan, its question to show, then the run of that plan — and that a long call hands back a run', async () => {
    // It said "No tool clones the whole org", and sent the person to a
    // terminal for a dry run and a --yes.
    const c = client();
    const answer = await c.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    });
    const said = String(answer.result?.instructions);

    expect(said).not.toContain('No tool clones the whole org');
    expect(said).not.toContain('--depth all --fit share');
    expect(said).toContain(
      'clone_org_plan, show the person the question its plan comes back with, then clone_org ' +
        'with that plan and confirm. Every clone of the whole org is anonymized, and so are ' +
        'those clone_record and clone_records make of a production source: no parameter turns ' +
        'it off, and none replaces all that is personal. A dry run and a plan say what stays: ask ' +
        'the person which they want before you confirm.',
    );
    expect(said).toContain(
      'A call still running after 45 seconds hands back a run: run_status follows it, run_stop ' +
        'stops it.',
    );
    // What the package rewrites (scripts/npm-package.mjs, REWRITES).
    expect(INSTRUCTIONS).toContain('run from a checkout of its repository. ');
    await c.close();
  });
});

describe('sandforge-mcp: a production source, cloned by clone_record and clone_records', () => {
  const RECORD = { source: 'SRC', target: 'SB', recordId: '001000000000001AAA', dryRun: true };
  const RECORDS = { source: 'SRC', target: 'SB', object: 'Account', limit: 5, dryRun: true };
  // The line the clone says of a production source, before its run.
  const PRODUCTION_LINE =
    'anonymize: on, SRC being a production org (--no-anonymize copies its personal data as it is)\n';

  it('never hands the clone --no-anonymize, and says of the flag its line names that no tool gives it, with the terminal and the file that do', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}', stderr: PRODUCTION_LINE }));
    const c = client(run);
    await c.initialized();

    const record = await c.call('clone_record', RECORD);
    const records = await c.call('clone_records', RECORDS);

    expect(ran.map(({ script }) => script)).toEqual(['sandforge-clone', 'sandforge-clone']);
    for (const { args } of ran) expect(args).not.toContain('--no-anonymize');
    expect(textOf(record)).toContain(
      "--no-anonymize, named above, is no parameter of any tool. An agent's clone of a " +
        'production source is always anonymized: no tool turns that off.',
    );
    expect(textOf(record)).toContain(
      `${commandOf('clone')} --record <id> --source <alias> --target <alias> --no-anonymize ` +
        'after its --dry-run, or in a sandforge.yaml whose resource says accept: { realData: ' +
        'true }',
    );
    expect(textOf(records)).toContain(
      `${commandOf('clone')} --query "SELECT Id FROM <object> WHERE … LIMIT <n>" --source ` +
        '<alias> --target <alias> --no-anonymize after its --dry-run',
    );
    await c.close();
  });

  it('refuses an argument that asks for the personal data as it is, in its words, before any script runs', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    for (const [tool, base] of [
      ['clone_record', RECORD],
      ['clone_records', RECORDS],
    ] as const) {
      for (const asked of [{ anonymize: false }, { acceptRealData: true }, { noAnonymize: true }]) {
        const refused = await c.call(tool, { ...base, ...asked });
        expect(refused.isError, `${tool} ${JSON.stringify(asked)}`).toBe(true);
        expect(refused.structuredContent).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
        expect(textOf(refused)).toContain(
          `${tool}: the anonymization of the source cannot be turned off.`,
        );
        expect(textOf(refused)).toContain('--no-anonymize after its --dry-run');
        expect(textOf(refused)).toContain('Nothing was run.');
      }
    }
    expect(ran).toEqual([]);
    await c.close();
  });

  it('hands the clone --anonymize when asked to anonymize any source, and the line default otherwise, the answer saying which', async () => {
    const SANDBOX_LINE = 'anonymize: off, the personal data copied as SRC holds it\n';
    const { ran, run } = scripts(() => ({
      stdout: JSON.stringify({ tool: 'sandforge-clone', dryRun: true, anonymize: false }),
      stderr: SANDBOX_LINE,
    }));
    const c = client(run);
    await c.initialized();

    const asked = await c.call('clone_record', { ...RECORD, anonymize: true });
    const records = await c.call('clone_records', { ...RECORDS, anonymize: true });
    const left = await c.call('clone_record', RECORD);
    const leftRecords = await c.call('clone_records', RECORDS);

    expect(asked.isError, textOf(asked)).toBe(false);
    expect(records.isError, textOf(records)).toBe(false);
    expect(ran[0]?.args).toContain('--anonymize');
    expect(ran[1]?.args).toContain('--anonymize');
    expect(ran[2]?.args).not.toContain('--anonymize');
    expect(ran[3]?.args).not.toContain('--anonymize');
    for (const { args } of ran) expect(args).not.toContain('--no-anonymize');
    // The answer carries the clone's own word on it, its JSON and its line.
    expect(left.structuredContent).toMatchObject({ answer: { anonymize: false } });
    expect(textOf(left)).toContain('anonymize: off, the personal data copied as SRC holds it');
    expect(leftRecords.structuredContent).toMatchObject({ answer: { anonymize: false } });
    await c.close();
  });

  it('says in the description of each what is replaced and what is not, and to ask the person', async () => {
    const c = client();
    await c.initialized();

    const tools = (await c.request('tools/list')).result?.tools as Array<{
      name: string;
      description: string;
    }>;
    for (const name of ['clone_record', 'clone_records']) {
      const description = tools.find((tool) => tool.name === name)?.description ?? '';
      expect(description, name).toContain(
        'A source that is a production org, or will not say whether it is one, is anonymized, ' +
          `always. ${briefWords('anonymizeEverything: true')} The dry run names the fields it ` +
          'recognizes and would copy: ask the person using you which they want before you confirm.',
      );
    }
    await c.close();
  });

  // What the clone's --json says of a production source anonymized as it is by default.
  const DEFAULT_ANSWER = {
    tool: 'sandforge-clone',
    dryRun: true,
    anonymize: true,
    anonymizationMode: 'standard',
    personalFieldsCopied: { Account: ['BillingCity', 'Name'], Lead: ['Company'] },
    writePlan: { objects: [{ objectApiName: 'Account', rows: 1 }] },
  };
  const ASKS = 'Ask the person using you before you confirm, and wait for the answer: ';

  it('names the fields a dry run would copy as they are and asks the person, whether or not a real run would be refused', async () => {
    for (const code of [0, 1]) {
      const { run } = scripts(() => ({ code, stdout: JSON.stringify(DEFAULT_ANSWER) }));
      const c = client(run);
      await c.initialized();
      for (const [tool, base] of [
        ['clone_record', RECORD],
        ['clone_records', RECORDS],
      ] as const) {
        const lines = textOf(await c.call(tool, base)).split('\n');
        expect(lines, `${tool} ${code}`).toContain('  Account: Name, BillingCity');
        // The lead is an object the clone reaches and writes no record of.
        expect(lines.some((line) => line.includes('Company'))).toBe(false);
        expect(lines.filter((line) => line.startsWith(ASKS))).toHaveLength(1);
      }
      await c.close();
    }
  });

  it('asks nothing once the clone has written, and says what it left all the same', async () => {
    const { run } = scripts(() => ({
      stdout: JSON.stringify({ ...DEFAULT_ANSWER, dryRun: false, writePlan: undefined }),
    }));
    const c = client(run);
    await c.initialized();

    const said = textOf(await c.call('clone_record', { ...RECORD, dryRun: false, confirm: 'SB' }));

    expect(said).toContain('Copied as they are: account and company names');
    expect(said).toContain('  Account: Name, BillingCity');
    expect(said).not.toContain(ASKS);
    await c.close();
  });

  it('hands the clone --anonymize-everything when asked to, or when the server is set to, and refuses anonymizeEverything: false', async () => {
    const { ran, run } = scripts(() => ({
      stdout: JSON.stringify({
        ...DEFAULT_ANSWER,
        anonymizationMode: 'everything',
        personalFieldsCopied: {},
      }),
    }));
    const c = client(run);
    await c.initialized();

    for (const [tool, base] of [
      ['clone_record', RECORD],
      ['clone_records', RECORDS],
    ] as const) {
      ran.length = 0;
      const asked = textOf(await c.call(tool, { ...base, anonymizeEverything: true }));
      expect(ran[0]?.args).toContain('--anonymize-everything');
      expect(asked).toContain(anonymizationWords('everything'));
      expect(asked).not.toContain('set for this server');
      expect(asked).not.toContain(ASKS);
      expect(asked).toContain(
        'No field SandForge recognizes is copied as it is: an empty personalFieldsCopied does not ' +
          'say that nothing personal is.',
      );

      const refused = await c.call(tool, { ...base, anonymizeEverything: false });
      expect(refused.structuredContent).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
      expect(textOf(refused)).toContain(`${tool}: anonymizeEverything takes true alone.`);
      expect(ran).toHaveLength(1);
      await c.call(tool, base);
      expect(ran[1]?.args).not.toContain('--anonymize-everything');

      // The clone that follows goes in its own mode, not the dry run's: both say so.
      expect(asked).toContain(
        'Give anonymizeEverything: true again in the clone: without it, it goes in the mode standard.',
      );
      const forgotten = textOf(await c.call(tool, { ...base, dryRun: false }));
      expect(forgotten).toContain(
        'It goes in the mode standard: anonymizeEverything: true has it go further, given here too.',
      );
      const kept = await c.call(tool, { ...base, dryRun: false, anonymizeEverything: true });
      expect(textOf(kept)).toContain('It goes in the mode everything. ');
      expect(ran).toHaveLength(2);
    }

    vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');
    try {
      ran.length = 0;
      const set = textOf(await c.call('clone_record', RECORD));
      expect(ran[0]?.args).toContain('--anonymize-everything');
      expect(set).toContain(
        'SANDFORGE_ANONYMIZATION=everything, set for this server, asks for it.',
      );
      expect(set).not.toContain('again in the clone');
    } finally {
      vi.unstubAllEnvs();
    }
    await c.close();
  });
});

describe('sandforge-mcp: the records a query chooses (clone_records)', () => {
  const clone = { source: 'SRC', target: 'SB' };

  it('clones the records its object, where, orderBy and limit choose as one query, or the ids it names, the most a run takes their limit or count', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    await c.call('clone_records', {
      ...clone,
      object: 'Account',
      where: "Industry = 'Energy'",
      orderBy: 'CreatedDate DESC',
      limit: 50,
      depth: 'direct',
      maxReadTotal: 20_000,
      dryRun: true,
    });
    await c.call('clone_records', {
      ...clone,
      recordIds: ['001000000000001AAA', '001000000000002AAA', '001000000000003AAA'],
      dryRun: false,
      confirm: 'SB',
      muteAutomation: true,
      checkpointFirst: {},
    });

    expect(ran).toEqual([
      {
        script: 'sandforge-clone',
        args: [
          '--query',
          "SELECT Id FROM Account WHERE Industry = 'Energy' ORDER BY CreatedDate DESC LIMIT 50",
          '--max-roots',
          '50',
          '--source',
          'SRC',
          '--target',
          'SB',
          '--depth',
          'direct',
          '--max-read-total',
          '20000',
          '--dry-run',
          '--json',
        ],
      },
      {
        script: 'sandforge-clone',
        args: [
          '--record',
          '001000000000001AAA',
          '--record',
          '001000000000002AAA',
          '--record',
          '001000000000003AAA',
          '--max-roots',
          '3',
          '--source',
          'SRC',
          '--target',
          'SB',
          '--mute-automation',
          '--checkpoint-first',
          '--json',
        ],
      },
    ]);
    await c.close();
  });

  it('refuses, before any script runs, a query and ids both or neither, a query without its limit, ids of two objects, and a query the clone would refuse, in its words', async () => {
    const { ran, run } = scripts();
    const c = client(run);
    await c.initialized();

    const refusals = {
      both: await c.call('clone_records', {
        ...clone,
        object: 'Account',
        limit: 5,
        recordIds: ['001000000000001AAA', '001000000000002AAA'],
        dryRun: true,
      }),
      neither: await c.call('clone_records', { ...clone, dryRun: true }),
      noLimit: await c.call('clone_records', { ...clone, object: 'Account', dryRun: true }),
      pastTheMost: await c.call('clone_records', {
        ...clone,
        object: 'Account',
        limit: 2001,
        dryRun: true,
      }),
      oneId: await c.call('clone_records', {
        ...clone,
        recordIds: ['001000000000001AAA'],
        dryRun: true,
      }),
      twoObjects: await c.call('clone_records', {
        ...clone,
        recordIds: ['001000000000001AAA', '003000000000001AAA'],
        dryRun: true,
      }),
      whereOfIds: await c.call('clone_records', {
        ...clone,
        recordIds: ['001000000000001AAA', '001000000000002AAA'],
        where: "Name = 'x'",
        dryRun: true,
      }),
      comment: await c.call('clone_records', {
        ...clone,
        object: 'Account',
        where: "Name = 'x' -- y",
        limit: 5,
        dryRun: true,
      }),
      grouped: await c.call('clone_records', {
        ...clone,
        object: 'Account',
        where: "Name = 'x' GROUP BY Name",
        limit: 5,
        dryRun: true,
      }),
      orderedByAFunction: await c.call('clone_records', {
        ...clone,
        object: 'Account',
        orderBy: 'COUNT(Id)',
        limit: 5,
        dryRun: true,
      }),
    };

    for (const [name, result] of Object.entries(refusals)) {
      expect(result.isError, name).toBe(true);
      expect(result.structuredContent, name).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
      expect(textOf(result), name).toContain('Nothing was run.');
    }
    expect(textOf(refusals.both)).toContain('give object, with limit,');
    expect(textOf(refusals.noLimit)).toContain('limit goes with object');
    expect(textOf(refusals.twoObjects)).toContain('the records of one object: these are of 2');
    expect(textOf(refusals.whereOfIds)).toContain('where goes with object');
    expect(textOf(refusals.grouped)).toContain(
      'where: The query’s GROUP BY changes the records it returns',
    );
    expect(textOf(refusals.grouped)).toContain('(ROOTS_QUERY_REFUSED)');
    expect(ran).toEqual([]);
    await c.close();
  });

  it('reads the refusal the clone said on a line of its own, exit 2 and no JSON, as its code and its words, and names the parameters that make the query', async () => {
    const said = refusedLine({
      code: 'ROOTS_QUERY_REFUSED',
      message:
        'The query’s OFFSET changes the records it returns, and the clone would read others ' +
        'than it shows: take it out. Nothing was read or written.',
    });
    const { run } = scripts(() => ({ code: 2, stderr: `${said}\n` }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('clone_records', {
      ...clone,
      object: 'Account',
      limit: 5,
      dryRun: true,
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({
      exitCode: 2,
      refused: {
        code: 'ROOTS_QUERY_REFUSED',
        message:
          'The query’s OFFSET changes the records it returns, and the clone would read others ' +
          'than it shows: take it out. Nothing was read or written.',
      },
    });
    expect(textOf(result)).toContain(
      'exit 2: the clone refused what it was asked before any org was reached',
    );
    expect(textOf(result)).toContain('change the parameter it names, then dryRun: true again');
    await c.close();
  });

  it('keeps that refusal beside the answer the clone gives it as it exits with --json', async () => {
    const said = refusedLine({
      code: 'ROOTS_QUERY_REFUSED',
      message: 'The query’s OFFSET changes the records it returns. Nothing was read or written.',
    });
    const answer = failureAnswer({ tool: 'sandforge-clone', exitCode: 2, stderr: `${said}\n` });
    const { run } = scripts(() => ({
      code: 2,
      stderr: `${said}\n`,
      stdout: `${JSON.stringify(answer, null, 2)}\n`,
    }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('clone_records', {
      ...clone,
      object: 'Account',
      limit: 5,
      dryRun: true,
    });

    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual({
      exitCode: 2,
      answer,
      refused: {
        code: 'ROOTS_QUERY_REFUSED',
        message: 'The query’s OFFSET changes the records it returns. Nothing was read or written.',
      },
    });
    await c.close();
  });

  it('answers a refusal of its volume with the limit and the orderBy that take as many records as fit, the query the clone names being made of them', async () => {
    // What the clone says, relayed by this server: its own --query, which no
    // parameter of this tool is. The call's limit and orderBy make it.
    const relayed = process.env[RELAYED_BY_VARIABLE];
    process.env[RELAYED_BY_VARIABLE] = 'sandforge mcp';
    let overStorage: string;
    let overTotal: string;
    try {
      const roots = {
        objectApiName: 'Account',
        count: 41,
        query: { where: "Industry = 'Energy'", limit: 41 },
        fits: 3,
      };
      overStorage =
        rootsStorageRefusal(
          { verdict: 'exceeds', estimateMB: 13, remainingMB: 5, maxMB: 5 },
          'SB',
          { ...roots, each: 'about 0.32 MB', past: 'what SB has left' },
        ) ?? '';
      overTotal = rootsMaxTotalRefusal(
        1_320,
        100,
        {
          ...roots,
          query: { ...roots.query, orderBy: 'Name ASC' },
          each: 'about 33 records',
          past: 'the 100 --max-total holds the run to',
        },
        true,
      );
    } finally {
      if (relayed === undefined) delete process.env[RELAYED_BY_VARIABLE];
      else process.env[RELAYED_BY_VARIABLE] = relayed;
    }
    const answered = (message: string, code: string) => () => ({
      code: 1,
      stdout: JSON.stringify({ dryRun: true, refusals: [{ code, message }] }),
      stderr: `  a real run would be refused (${code}): ${message}\n`,
    });
    const call = async (message: string, code: string, orderBy?: string) => {
      const c = client(scripts(answered(message, code)).run);
      await c.initialized();
      const result = await c.call('clone_records', {
        source: 'SRC',
        target: 'SB',
        object: 'Account',
        where: "Industry = 'Energy'",
        ...(orderBy !== undefined ? { orderBy } : {}),
        limit: 41,
        dryRun: true,
      });
      await c.close();
      return textOf(result);
    };

    const storage = await call(overStorage, 'STORAGE_EXCEEDED');
    const total = await call(overTotal, 'MAX_TOTAL_EXCEEDED', 'Name ASC');

    // Relayed as the clone said it, then read for this tool.
    expect(storage).toContain(
      `this script's own --query "SELECT Id FROM Account WHERE Industry = '…' ORDER BY ` +
        `CreatedDate DESC, Id DESC LIMIT 3"`,
    );
    expect(storage).toContain(
      '--query, named above, is this call with limit: 3 and orderBy: "CreatedDate DESC, Id ' +
        'DESC", its object and where as they were: dryRun: true first.',
    );
    expect(total).toContain(
      '--query, named above, is this call with limit: 3 and orderBy: "Name ASC", its object ' +
        'and where as they were: dryRun: true first.',
    );
  });

  it('says how to take a run back, and names the parameter each flag of its lines stands for', async () => {
    const { run } = scripts(() => ({
      code: 1,
      stdout: '',
      stderr:
        'refused (READ_BOUND_EXCEEDED): 61,000 records to read, past --max-read-total 50000\n' +
        'refused (ROOTS_EXCEEDED): give --max-roots 300\n',
    }));
    const c = client(run);
    await c.initialized();
    const refused = await c.call('clone_records', {
      ...clone,
      object: 'Account',
      limit: 5,
      dryRun: true,
    });
    await c.close();

    const done = scripts(() => ({
      stdout: JSON.stringify({ journal: '/j/forge-runs/fr-1.ndjson' }),
    }));
    const d = client(done.run);
    await d.initialized();
    const wrote = await d.call('clone_records', {
      ...clone,
      object: 'Account',
      limit: 5,
      dryRun: false,
      confirm: 'SB',
    });
    const dry = await d.call('clone_records', {
      ...clone,
      object: 'Account',
      limit: 5,
      dryRun: true,
    });

    expect(textOf(refused)).toContain(
      "--max-read-total, named above, is this tool's maxReadTotal.",
    );
    expect(textOf(refused)).toContain("--max-roots, named above, is this tool's limit");
    expect(refused.structuredContent.refused).toMatchObject({ code: 'READ_BOUND_EXCEEDED' });
    expect(textOf(wrote)).toContain(
      'run_remove with module "forge" and run "/j/forge-runs/fr-1.ndjson" deletes what this run created.',
    );
    expect(textOf(dry)).not.toContain('run_remove with');
    await d.close();
  });

  describe('a field only the target requires', () => {
    // Run for real, a dry run said every account would be refused for a
    // field only the target requires, and no call could give it a value.
    const defaultValues = [{ object: 'Account', field: 'Region__c', value: 'Quokka' }];
    let journalDir: string;
    beforeEach(() => {
      journalDir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-values-'));
    });
    afterEach(() => {
      rmSync(journalDir, { recursive: true, force: true });
    });

    /** A clone that refuses every account whose required field its `--config` gives no value. */
    const accounts = () => {
      const read: string[] = [];
      const { ran, run } = scripts((_script, args) => {
        const at = args.indexOf('--config');
        const config = at < 0 ? '{}' : readFileSync(args[at + 1] ?? '', 'utf8');
        if (at >= 0) read.push(config);
        const { defaultValues: given = [] } = JSON.parse(config) as {
          defaultValues?: typeof defaultValues;
        };
        const gap = (field: string) => ({
          kind: 'required_field_missing',
          severity: 'blocking',
          objectApiName: 'Account',
          field,
          detail: { type: 'string', reason: 'notInSource' },
          ...(given.some((each) => each.field === field) ? { answeredBy: 'default' } : {}),
        });
        const dryRun = args.includes('--dry-run');
        return {
          stdout: JSON.stringify({
            dryRun,
            targetGaps: {
              gaps: [
                gap('Region__c'),
                { kind: 'validation_rule', severity: 'warning', objectApiName: 'Account' },
              ],
            },
            ...(dryRun
              ? { writePlan: { objects: [{ objectApiName: 'Account', rows: 3 }], totalRows: 3 } }
              : { result: { successCount: given.length > 0 ? 3 : 0 } }),
          }),
        };
      });
      return { ran, run, read };
    };

    it.each([
      ['clone_records', { ...clone, object: 'Account', limit: 3 }],
      ['clone_record', { ...clone, recordId: '001000000000001AAA' }],
    ])(
      'is named by the dry run of %s, given its value by the next, and by the run that writes',
      async (tool, args) => {
        const { ran, run, read } = accounts();
        const logged: string[] = [];
        const c = client(run, { journalDir, log: (line) => logged.push(line) });
        await c.initialized();

        const without = await c.call(tool, { ...args, dryRun: true });
        const dry = await c.call(tool, { ...args, dryRun: true, defaultValues });
        const wrote = await c.call(tool, { ...args, dryRun: false, confirm: 'SB', defaultValues });
        await c.close();

        expect(textOf(without)).toContain(
          'Account.Region__c is a field SB requires that the clone does not write: a real run ' +
            'sees every record of Account refused, unless defaultValues gives it a value.',
        );
        expect(textOf(without)).toContain(
          `Ask the person using you for the value, then call ${tool} again, its dry run first, ` +
            'with defaultValues: [{"object":"Account","field":"Region__c","value":"…"}].',
        );
        expect(textOf(without)).not.toContain('terminal');
        expect(ran[0]?.args).not.toContain('--config');

        expect(textOf(dry)).not.toContain('Account.Region__c is a field');
        expect(textOf(dry)).toContain(
          'This dry run was given defaultValues for Account.Region__c: ' +
            `give ${tool} the same with dryRun: false, or its run goes without them.`,
        );
        expect(wrote.isError, textOf(wrote)).toBe(false);
        expect(read.map((each) => JSON.parse(each) as unknown)).toEqual([
          { defaultValues },
          { defaultValues },
        ]);

        // The line names the file, taken away with the run; no line says the value.
        const files = ran.slice(1).map((each) => each.args.at(-1) ?? '');
        expect(new Set(files).size).toBe(2);
        for (const file of files) {
          expect(file.endsWith('.config.json')).toBe(true);
          expect(existsSync(file)).toBe(false);
        }
        expect(logged.join('\n')).toContain('--config');
        expect(logged.join('\n')).not.toContain('Quokka');
        expect([textOf(dry), textOf(wrote)].join('\n')).not.toContain('Quokka');
      },
    );

    it('refuses a value of no field, before any script runs', async () => {
      const { ran, run } = accounts();
      const c = client(run, { journalDir });
      await c.initialized();

      const refused = await c.call('clone_record', {
        ...clone,
        recordId: '001000000000001AAA',
        dryRun: true,
        defaultValues: [{ object: 'Account', value: 'Quokka' }],
      });
      await c.close();

      expect(refused.structuredContent.refusal).toMatchObject({ code: 'ARGUMENTS' });
      expect(textOf(refused)).toContain('defaultValues.0.field');
      expect(ran).toEqual([]);
    });
  });
});

describe('sandforge-mcp: the draw of a sample of the whole org', () => {
  it('hands the oldest roots, a window of dates, the conditions of the roots and the strata to the dry run’s line', () => {
    const line = cloneOrgPlanLine({
      source: 'SRC',
      target: 'TGT',
      fit: 'share',
      fitDraw: 'oldest',
      fitWindow: { field: 'created', from: '2025-01-01', to: '2025-06-30T12:00:00Z' },
      fitWhere: [
        { objectApiName: 'Account', where: "BillingCountry = 'France'" },
        { objectApiName: 'Case', where: "Status = 'New'" },
      ],
      fitStrata: ['RecordTypeId', 'Case.Priority'],
    });
    const lastDays = cloneOrgPlanLine({
      source: 'SRC',
      target: 'TGT',
      fit: 'share',
      fitWindow: { field: 'modified', lastDays: 30 },
    });
    const openEnded = cloneOrgPlanLine({
      source: 'SRC',
      target: 'TGT',
      fit: 'share',
      fitWindow: { field: 'created', to: '2024-12-31' },
    });

    expect(line.slice(line.indexOf('--fit-draw'), line.indexOf('--anonymize'))).toEqual([
      '--fit-draw',
      'oldest',
      '--fit-window',
      'created:2025-01-01..2025-06-30T12:00:00Z',
      '--fit-where',
      "Account=BillingCountry = 'France'",
      '--fit-where',
      "Case=Status = 'New'",
      '--fit-strata',
      'RecordTypeId',
      '--fit-strata',
      'Case.Priority',
    ]);
    expect(lastDays).toContain('modified:30d');
    expect(openEnded).toContain('created:..2024-12-31');
  });

  it('refuses, before any script runs, a window with both bounds and days or neither, one that ends before it starts, a date the calendar has not, a condition with a comment, two strata of one object, and any of them without fit', async () => {
    const { ran, run } = scripts();
    const c = client(run);
    await c.initialized();
    const plan = { source: 'SRC', target: 'TGT', fit: 'share' };

    const refusals = [
      await c.call('clone_org_plan', {
        ...plan,
        fitWindow: { field: 'created', from: '2025-01-01', lastDays: 30 },
      }),
      await c.call('clone_org_plan', { ...plan, fitWindow: { field: 'created' } }),
      await c.call('clone_org_plan', {
        ...plan,
        fitWindow: { field: 'created', from: '2025-07-01', to: '2025-06-30' },
      }),
      await c.call('clone_org_plan', {
        ...plan,
        fitWindow: { field: 'created', from: '2025-02-30' },
      }),
      await c.call('clone_org_plan', {
        ...plan,
        fitWindow: { field: 'CreatedDate', lastDays: 3 },
      }),
      await c.call('clone_org_plan', {
        ...plan,
        fitWhere: [{ objectApiName: 'Account', where: "Name = 'x' /* y */" }],
      }),
      await c.call('clone_org_plan', { ...plan, fitStrata: ['Account.Type', 'Account.Rating'] }),
      await c.call('clone_org_plan', { ...plan, fitStrata: ['--fit-whole'] }),
      await c.call('clone_org_plan', { ...plan, fitDraw: 'newest' }),
      await c.call('clone_org_plan', {
        source: 'SRC',
        target: 'TGT',
        fitStrata: ['RecordTypeId'],
      }),
    ];

    for (const result of refusals) {
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
    }
    expect(textOf(refusals[0] as CallResult)).toContain(
      'a window gives from, to or both, or lastDays',
    );
    expect(textOf(refusals[2] as CallResult)).toContain('a window starts before it ends');
    expect(textOf(refusals[6] as CallResult)).toContain(
      'the roots of Account are stratified by one field at most',
    );
    expect(textOf(refusals[9] as CallResult)).toContain('the fit* parameters go with fit: "share"');
    expect(ran).toEqual([]);
    await c.close();
  });

  it('names the parameter of each flag of the draw a refusal names, and says a draw refused for what it was asked keeps no plan', async () => {
    const journalDir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-draw-'));
    try {
      const invalid = {
        refused: {
          code: 'SAMPLE_DRAW_INVALID',
          message:
            'The source refuses the condition --fit-where gives Account, and Case has no field ' +
            'Priority__c that --fit-strata names; --fit-window reads CreatedDate.',
        },
      };
      const { run } = scripts(() => ({
        code: 2,
        stdout: JSON.stringify(invalid),
        stderr: `refused (SAMPLE_DRAW_INVALID): ${invalid.refused.message}\n`,
      }));
      const c = client(run, { journalDir });
      await c.initialized();

      const result = await c.call('clone_org_plan', {
        source: 'SRC',
        target: 'TGT',
        fit: 'share',
        fitWhere: [{ objectApiName: 'Account', where: "Name = 'x'" }],
      });

      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain(
        'exit 2: refused for what it was asked, before any record was drawn',
      );
      expect(textOf(result)).toContain(
        "--fit-where, named above, is this tool's fitWhere, an objectApiName and the where its roots match.",
      );
      expect(textOf(result)).toContain("--fit-strata, named above, is this tool's fitStrata");
      expect(textOf(result)).toContain("--fit-window, named above, is this tool's fitWindow");
      expect(result.structuredContent).toMatchObject({ exitCode: 2, answer: invalid });
      expect(result.structuredContent.plan).toBeUndefined();
      await c.close();
    } finally {
      rmSync(journalDir, { recursive: true, force: true });
    }
  });

  it('says how the roots of a plan were drawn, and carries what the dry run said of them', () => {
    const receipt: ClonePlanReceipt = {
      version: 1,
      id: 'co-20261115-101500-ab12',
      createdAt: '2026-11-15T10:15:00.000Z',
      expiresAt: '2026-11-16T10:15:00.000Z',
      source: 'SRC',
      target: 'TGT',
      args: [],
      mode: 'sample',
      totalRows: 120,
      accepted: [],
      runs: [],
    };
    const roots = {
      window: { field: 'CreatedDate', from: '2025-01-01T00:00:00Z' },
      strata: [{ objectApiName: 'Account', field: 'RecordTypeId', values: [] }],
    };
    const drawn = planSummaryOf(receipt, {
      wholeOrg: {
        wouldInsert: [{}, {}],
        sample: { share: 0.25, seed: 1, draw: 'oldest', budget: { limitedBy: 'draw' }, roots },
      },
    });
    const uniform = planSummaryOf(receipt, {
      wholeOrg: { wouldInsert: [{}], sample: { share: 0.5, seed: 1, draw: 'uniform' } },
    });

    expect(drawn.sample).toEqual({
      share: 0.25,
      seed: 1,
      draw: 'oldest',
      limitedBy: 'draw',
      roots,
    });
    expect(planLines(drawn)[0]).toContain(
      "a sample of SRC, 25 % of each object's roots, its roots drawn oldest first, within a " +
        'window of their dates, by strata (plan.sample.roots says how), held by draw,',
    );
    expect(planLines(uniform)[0]).toContain("50 % of each object's roots, anonymized");
    const lasting = (durationSeconds: number): string | undefined =>
      planLines({ ...uniform, durationSeconds })[0];
    expect(lasting(0.6000000000000002)).toContain('; its writes take about 1 second. It holds');
    expect(lasting(89.6)).toContain('; its writes take about 90 seconds. It holds');
    expect(uniform.sample?.roots).toBeUndefined();
  });
});

describe('sandforge-mcp: a checkpoint replayed into another org', () => {
  const CHECKPOINT = 'ck-20261101-110000-c3d4';

  it('says how to rewind the other org to the checkpoint a replay took first, with the parameter a sandbox marked Staging asks', async () => {
    const first = {
      state: 'taken' as const,
      checkpointId: 'ck-20261102-090000-e5f6',
      staging: true as const,
    };
    const { run } = scripts(() => ({
      stdout: JSON.stringify({ checkpoint: { id: CHECKPOINT }, checkpointFirst: first }),
      stderr: rewindAsksLines(first, 'SB').join('\n'),
    }));
    const c = client(run);
    await c.initialized();

    const text = textOf(
      await c.call('checkpoint_replay', {
        checkpoint: CHECKPOINT,
        target: 'SB',
        dryRun: false,
        maxRecords: 3,
        confirm: 'SB',
        checkpointFirst: {},
        acceptStaging: true,
      }),
    );

    expect(text).toContain('checkpoint_rewind with checkpoint "ck-20261102-090000-e5f6" returns');
    expect(text).toContain('it is refused without acceptStaging: true when it deletes records');
    // The replay was given its own: the line below is the rewind's.
    expect(text).not.toContain('--accept-staging, named above');
    await c.close();
  });

  it('runs the dry run of a replay with its choices, the replay with the count its dry run said and --yes once confirmed, and its verification with neither', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    await c.call('checkpoint_replay', {
      checkpoint: CHECKPOINT,
      target: 'SB',
      dryRun: true,
      objects: ['Account', 'Contact'],
      excludedObjects: ['Task'],
      owners: 'me',
      customSettings: true,
      mask: true,
      acceptEmails: true,
      checkpointFirst: { keepDays: 3 },
    });
    await c.call('checkpoint_replay', {
      checkpoint: 'Before UAT',
      from: '00D000000000001AAA',
      target: 'SB',
      dryRun: false,
      maxRecords: 412,
      confirm: 'SB',
      again: true,
      muteAutomation: true,
      acceptAutomation: true,
    });
    await c.call('checkpoint_replay', { checkpoint: CHECKPOINT, target: 'SB', verify: true });

    expect(ran).toEqual([
      {
        script: 'sandforge-checkpoint',
        args: [
          'replay',
          '--checkpoint',
          CHECKPOINT,
          '--target',
          'SB',
          '--dry-run',
          '--objects',
          'Account,Contact',
          '--exclude-object',
          'Task',
          '--owners',
          'me',
          '--custom-settings',
          '--mask',
          '--accept-emails',
          '--checkpoint-first',
          '--checkpoint-keep-days',
          '3',
          '--json',
        ],
      },
      {
        script: 'sandforge-checkpoint',
        args: [
          'replay',
          '--checkpoint',
          'Before UAT',
          '--from',
          '00D000000000001AAA',
          '--target',
          'SB',
          '--again',
          '--mute-automation',
          '--accept-automation',
          '--max-records',
          '412',
          '--yes',
          '--json',
        ],
      },
      {
        script: 'sandforge-checkpoint',
        args: ['replay', '--checkpoint', CHECKPOINT, '--target', 'SB', '--verify', '--json'],
      },
    ]);
    await c.close();
  });

  describe('masked in the mode everything', () => {
    const asked = { checkpoint: CHECKPOINT, target: 'SB' };
    const FLAG = '--anonymize-everything';

    /** The answer of the script to a line, its choices as it reads them. */
    const answering = (args: readonly string[]): Partial<CommandRun> => ({
      stdout: JSON.stringify({
        command: 'replay',
        choices: {
          mask: args.includes(FLAG) || args.includes('--mask'),
          ...(args.includes(FLAG) ? { anonymizationMode: 'everything' } : {}),
        },
        plan: { perObject: [{ toInsert: 12 }] },
      }),
    });

    afterEach(() => vi.unstubAllEnvs());

    it('gives the flag to the dry run and to the replay asked for it, whose answers say what stays', async () => {
      const { ran, run } = scripts((_script, args) => answering(args));
      const c = client(run);
      await c.initialized();

      const planned = await c.call('checkpoint_replay', {
        ...asked,
        dryRun: true,
        anonymizeEverything: true,
      });
      const replayed = await c.call('checkpoint_replay', {
        ...asked,
        dryRun: false,
        maxRecords: 12,
        confirm: 'SB',
        anonymizeEverything: true,
      });

      expect(ran.map((line) => line.args.slice(5))).toEqual([
        ['--dry-run', FLAG, '--json'],
        [FLAG, '--max-records', '12', '--yes', '--json'],
      ]);
      const said = `This replay is masked. ${replayMaskingWords('everything')}`;
      const again =
        'Give anonymizeEverything: true again in the replay: without it, it masks as mask says.';
      expect(textOf(planned)).toContain(said);
      expect(textOf(planned)).toContain(again);
      expect(textOf(planned)).not.toContain('Ask the person using you before you confirm');
      expect(textOf(replayed)).toContain(said);
      expect(textOf(replayed)).not.toContain(again);
      await c.close();
    });

    it('says of a replay that masks nothing that it does not mask, confirmed or not, and that the dry run it follows asked for everything where it did', async () => {
      const { ran, run } = scripts((_script, args) => answering(args));
      const c = client(run);
      await c.initialized();
      const write = { ...asked, dryRun: false, maxRecords: 12 };
      const ASIS = 'It does not mask: personal data goes as the checkpoint holds it';
      const FOLLOWS =
        'The dry run before it asked for everything, this call does not: give ' +
        'anonymizeEverything: true here too for the replay to go as the dry run said.';

      // No dry run of this server asked for more.
      await c.call('checkpoint_replay', { ...asked, dryRun: true });
      const plain = textOf(await c.call('checkpoint_replay', write));
      expect(plain).toContain(ASIS);
      expect(plain).not.toContain(FOLLOWS);

      await c.call('checkpoint_replay', { ...asked, dryRun: true, anonymizeEverything: true });
      const unconfirmed = await c.call('checkpoint_replay', write);
      expect(unconfirmed.structuredContent).toMatchObject({ refusal: { code: 'CONFIRM' } });
      expect(textOf(unconfirmed)).toContain(ASIS);
      expect(textOf(unconfirmed)).toContain(FOLLOWS);
      const masked = textOf(await c.call('checkpoint_replay', { ...write, mask: true }));
      expect(masked).toContain('It goes in the mode standard: ');
      expect(masked).toContain(FOLLOWS);
      // Another org's replay follows no dry run of this one.
      expect(textOf(await c.call('checkpoint_replay', { ...write, target: 'SB2' }))).not.toContain(
        FOLLOWS,
      );

      const confirmed = await c.call('checkpoint_replay', { ...write, confirm: 'SB' });
      expect(ran.at(-1)?.args).not.toContain(FLAG);
      expect(textOf(confirmed)).toContain('This replay does not mask: personal data went as the');
      expect(textOf(confirmed)).toContain(
        'The dry run before it asked for everything, this call did not',
      );
      // Given again, as the refusal says, it goes in everything, and nothing is left to say.
      const again = await c.call('checkpoint_replay', {
        ...write,
        confirm: 'SB',
        anonymizeEverything: true,
      });
      expect(ran.at(-1)?.args).toContain(FLAG);
      expect(textOf(again)).not.toContain('The dry run before it');
      await c.close();
    });

    it('says of a replay by mask alone what stays, and asks the person before it writes; of one that does not mask, that it does not', async () => {
      const { run } = scripts((_script, args) => answering(args));
      const c = client(run);
      await c.initialized();

      const masked = await c.call('checkpoint_replay', { ...asked, dryRun: true, mask: true });
      const asIs = await c.call('checkpoint_replay', { ...asked, dryRun: true });

      expect(textOf(masked)).toContain(
        `This replay is masked. ${replayMaskingWords('standard')}\nAsk the person using you ` +
          'before you confirm, and wait for the answer: should most of those be replaced too ' +
          '(anonymizeEverything: true in the dry run and in the replay), or copied as they are?',
      );
      expect(textOf(asIs)).not.toContain('This replay is masked');
      expect(textOf(asIs)).toContain('This replay does not mask: personal data goes as the');
      expect(textOf(asIs)).not.toContain('Ask the person using you before you confirm');
      await c.close();
    });

    it('refuses false, and any choice of a verification, before a script runs, naming the way', async () => {
      const { ran, run } = scripts();
      const c = client(run);
      await c.initialized();

      const less = await c.call('checkpoint_replay', {
        ...asked,
        dryRun: true,
        anonymizeEverything: false,
      });
      const verified = await c.call('checkpoint_replay', {
        ...asked,
        verify: true,
        anonymizeEverything: true,
      });
      const unconfirmed = await c.call('checkpoint_replay', {
        ...asked,
        dryRun: false,
        maxRecords: 12,
        mask: true,
      });

      expect(less.isError).toBe(true);
      expect(textOf(less)).toContain(
        'checkpoint_replay: anonymizeEverything takes true alone. Left out, the replay masks ' +
          'when mask says so. Nothing was run.',
      );
      expect(verified.structuredContent).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
      expect(textOf(verified)).toContain(
        'anonymizeEverything goes with a replay or its dry run: verify reads the choices',
      );
      expect(textOf(unconfirmed)).toContain(
        'It goes in the mode standard: anonymizeEverything: true has it go further, given here too.',
      );
      expect(ran).toEqual([]);
      await c.close();
    });

    it('is asked for by the setting of the server, which no call lowers, and never of a verification, whose line refuses it', async () => {
      vi.stubEnv('SANDFORGE_ANONYMIZATION', 'everything');
      const { ran, run } = scripts((_script, args) => answering(args));
      const c = client(run);
      await c.initialized();

      const planned = await c.call('checkpoint_replay', { ...asked, dryRun: true });
      await c.call('checkpoint_replay', { ...asked, dryRun: true, mask: false });
      await c.call('checkpoint_replay', { ...asked, verify: true });
      const less = await c.call('checkpoint_replay', {
        ...asked,
        dryRun: true,
        anonymizeEverything: false,
      });

      expect(ran.map((line) => line.args.slice(5))).toEqual([
        ['--dry-run', FLAG, '--json'],
        ['--dry-run', FLAG, '--json'],
        ['--verify', '--json'],
      ]);
      // As the script reads them: a flag it refuses would have the verification refused.
      for (const { args } of ran) {
        expect(() =>
          parseReplay(
            args.filter((word) => word !== '--json'),
            (line) => {
              throw new Error(line);
            },
            {},
          ),
        ).not.toThrow();
      }
      expect(textOf(planned)).toContain(
        `${replayMaskingWords('everything')} SANDFORGE_ANONYMIZATION=everything, set for this ` +
          'server, asks for it.',
      );
      expect(textOf(planned)).not.toContain('Give anonymizeEverything: true again');
      expect(textOf(less)).toContain(
        'checkpoint_replay: anonymizeEverything takes true alone. This server is set to ' +
          'anonymize everything (SANDFORGE_ANONYMIZATION=everything), and no call asks for ' +
          'less: leave it out. Nothing was run.',
      );
      await c.close();
    });
  });

  it('accepts by acceptUnmask and acceptErased, and never on its own, what a replay is refused for as DataOps masked or erased its org since, and never with a verification', async () => {
    // As sandforge checkpoint replay ends once refused so.
    const message =
      'a replay would be refused (REWIND_PREDATES_ERASURE): DataOps masked Contact.Email in SRC ' +
      'on 2026-11-22 08:15 UTC and erased a person from Contact on 2026-11-22 09:15 UTC. Replay ' +
      'refused; give --accept-unmask and --accept-erased to sandforge checkpoint replay to ' +
      'replay it all the same. Nothing was written.\n';
    let next: Partial<CommandRun> = { code: 1, stderr: message };
    const { ran, run } = scripts(() => next);
    const c = client(run);
    await c.initialized();
    const asked = { checkpoint: CHECKPOINT, target: 'SB' };

    const refused = await c.call('checkpoint_replay', { ...asked, dryRun: true });
    next = { stdout: '{}' };
    await c.call('checkpoint_replay', {
      ...asked,
      dryRun: false,
      maxRecords: 412,
      confirm: 'SB',
      acceptUnmask: true,
      acceptErased: true,
    });
    const verified = await c.call('checkpoint_replay', {
      ...asked,
      verify: true,
      acceptUnmask: true,
    });

    expect(refused.isError).toBe(true);
    for (const [flag, param] of [
      ['--accept-unmask', 'acceptUnmask'],
      ['--accept-erased', 'acceptErased'],
    ]) {
      expect(textOf(refused)).toContain(
        `${flag}, named above, is this tool's ${param}: true. Give it only once the person ` +
          'using you has accepted what it lets through.',
      );
    }
    expect(ran.map((line) => line.args.slice(5))).toEqual([
      ['--dry-run', '--json'],
      ['--accept-unmask', '--accept-erased', '--max-records', '412', '--yes', '--json'],
    ]);
    expect(verified.structuredContent).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
    expect(textOf(verified)).toContain('acceptUnmask goes with a replay or its dry run');
    await c.close();
  });

  it('accepts by acceptUnreadClassification, by name, the objects a masked replay is refused for as no org says their classification', async () => {
    const message =
      'a replay would be refused (CLASSIFICATION_UNREAD): The checkpoint keeps no classification ' +
      'of these objects, and SB did not say how it classifies in Setup the fields of Contact ' +
      '(INSUFFICIENT_ACCESS). Or accept that such a field is written as the checkpoint holds it: ' +
      '--accept-unread-classification Contact. Nothing was written.\n';
    let next: Partial<CommandRun> = { code: 1, stderr: message };
    const { ran, run } = scripts(() => next);
    const c = client(run);
    await c.initialized();
    const asked = { checkpoint: CHECKPOINT, target: 'SB', mask: true };

    const refused = await c.call('checkpoint_replay', { ...asked, dryRun: true });
    next = { stdout: '{}' };
    const accepting = { acceptUnreadClassification: ['Contact', 'Dossier__c'] };
    await c.call('checkpoint_replay', { ...asked, dryRun: true, ...accepting });
    const verified = await c.call('checkpoint_replay', {
      checkpoint: CHECKPOINT,
      target: 'SB',
      verify: true,
      ...accepting,
    });
    const all = await c.call('checkpoint_replay', {
      ...asked,
      dryRun: true,
      acceptUnreadClassification: ['*'],
    });

    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain(
      "--accept-unread-classification, named above, is this tool's acceptUnreadClassification: " +
        'those objects, by API name, in a list. Give it only once the person using you has ' +
        'accepted that a field that classification alone names as personal is written there as ' +
        'the checkpoint holds it.',
    );
    expect(ran.map((line) => line.args.slice(5))).toEqual([
      ['--dry-run', '--mask', '--json'],
      ['--dry-run', '--mask', '--accept-unread-classification', 'Contact,Dossier__c', '--json'],
    ]);
    expect(textOf(verified)).toContain('acceptUnreadClassification goes with a replay or its dry');
    expect(all.isError).toBe(true);
    await c.close();
  });

  it('replays a file a teammate sent with its key read from the variable keyEnv names, and refuses a key given as an argument without repeating it', async () => {
    // A key as an export shows it, and the same with its dashes left out.
    const key = archiveKeyText(Buffer.alloc(32, 7));
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    await c.call('checkpoint_replay', {
      file: '/shared/recette.sfcheckpoint',
      keyEnv: 'D8_KEY',
      target: 'SB',
      dryRun: true,
    });
    const refusals = {
      asAnArgument: await c.call('checkpoint_replay', {
        file: '/shared/recette.sfcheckpoint',
        key,
        target: 'SB',
        dryRun: true,
      }),
      asItsName: await c.call('checkpoint_replay', {
        file: '/shared/recette.sfcheckpoint',
        keyEnv: key.replace(/-/g, ''),
        target: 'SB',
        dryRun: true,
      }),
      noVariable: await c.call('checkpoint_replay', {
        file: '/shared/recette.sfcheckpoint',
        target: 'SB',
        dryRun: true,
      }),
      kept: await c.call('checkpoint_replay', {
        checkpoint: CHECKPOINT,
        keyEnv: 'D8_KEY',
        target: 'SB',
        dryRun: true,
      }),
      both: await c.call('checkpoint_replay', {
        checkpoint: CHECKPOINT,
        file: '/shared/recette.sfcheckpoint',
        keyEnv: 'D8_KEY',
        target: 'SB',
        dryRun: true,
      }),
    };

    expect(ran).toEqual([
      {
        script: 'sandforge-checkpoint',
        args: [
          'replay',
          '--file',
          '/shared/recette.sfcheckpoint',
          '--key-env',
          'D8_KEY',
          '--target',
          'SB',
          '--dry-run',
          '--json',
        ],
      },
    ]);
    for (const [name, result] of Object.entries(refusals)) {
      expect(result.isError, name).toBe(true);
      expect(result.structuredContent, name).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
      expect(JSON.stringify(result), name).not.toContain(key);
      expect(JSON.stringify(result), name).not.toContain(key.replace(/-/g, ''));
    }
    expect(textOf(refusals.asAnArgument)).toContain('checkpoint_replay takes no key (key)');
    expect(textOf(refusals.asItsName)).toContain(
      'the name of the variable that holds the key, never the key',
    );
    expect(textOf(refusals.noVariable)).toContain('a file goes with keyEnv');
    expect(textOf(refusals.kept)).toContain('keyEnv goes with file');
    await c.close();
  });

  it('refuses, before any script runs, a replay that writes without the count of its dry run, a dry run and a verification both or neither, a verification given choices, and a checkpoint named without its org', async () => {
    const { ran, run } = scripts();
    const c = client(run);
    await c.initialized();
    const replay = { checkpoint: CHECKPOINT, target: 'SB' };

    const refusals = {
      noCount: await c.call('checkpoint_replay', { ...replay, dryRun: false, confirm: 'SB' }),
      countOfADryRun: await c.call('checkpoint_replay', { ...replay, dryRun: true, maxRecords: 3 }),
      neither: await c.call('checkpoint_replay', replay),
      both: await c.call('checkpoint_replay', { ...replay, dryRun: true, verify: true }),
      verifyWithChoices: await c.call('checkpoint_replay', {
        ...replay,
        verify: true,
        mask: true,
      }),
      named: await c.call('checkpoint_replay', {
        checkpoint: 'Before UAT',
        target: 'SB',
        dryRun: true,
      }),
      noRealData: await c.call('checkpoint_replay', { ...replay, dryRun: true, noRealData: true }),
      removalNamed: await c.call('checkpoint_replay_remove', {
        checkpoint: 'latest',
        target: 'SB',
        preview: true,
      }),
    };

    for (const [name, result] of Object.entries(refusals)) {
      expect(result.isError, name).toBe(true);
      expect(result.structuredContent, name).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
    }
    expect(textOf(refusals.noCount)).toContain(
      'maxRecords: a replay that writes takes maxRecords, the count its dry run said',
    );
    expect(textOf(refusals.verifyWithChoices)).toContain(
      'mask goes with a replay or its dry run: verify reads the choices',
    );
    expect(textOf(refusals.named)).toContain('"Before UAT" is not a checkpoint\'s id');
    expect(textOf(refusals.removalNamed)).toContain('"latest" is not a checkpoint\'s id');
    expect(ran).toEqual([]);
    await c.close();
  });

  it('hands acceptStaging to a replay, its dry run and its removal, names it where they are refused in a sandbox marked Staging, and takes none of it for a verification', async () => {
    const { code, message } = stagingRefusal('SB', 'replay');
    const { ran, run } = scripts(() => ({
      code: 1,
      stdout: JSON.stringify({ command: 'replay', refused: { code, message } }),
      stderr: `refused (${code}): ${message}\n`,
    }));
    const c = client(run);
    await c.initialized();
    const replay = { checkpoint: CHECKPOINT, target: 'SB' };
    const go = { ...replay, dryRun: false, maxRecords: 412, confirm: 'SB' };

    const refused = await c.call('checkpoint_replay', go);
    const removal = await c.call('checkpoint_replay_remove', { ...replay, confirm: 'SB' });
    for (const result of [refused, removal]) {
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain(
        "--accept-staging, named above, is this tool's acceptStaging: true. Give it only once " +
          'the person using you has accepted what it lets through.',
      );
    }
    await c.call('checkpoint_replay', { ...replay, dryRun: true, acceptStaging: true });
    await c.call('checkpoint_replay', { ...go, acceptStaging: true });
    await c.call('checkpoint_replay_remove', { ...replay, confirm: 'SB', acceptStaging: true });
    expect(ran.map(({ args }) => args.includes('--accept-staging'))).toEqual([
      false,
      false,
      true,
      true,
      true,
    ]);

    const verified = await c.call('checkpoint_replay', {
      ...replay,
      verify: true,
      acceptStaging: true,
    });
    expect(verified.structuredContent).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
    expect(ran).toHaveLength(5);
    await c.close();
  });

  it('says after a dry run the replay that writes, with the count it said, and names the parameter of each flag its lines name', async () => {
    const dry = {
      command: 'replay',
      dryRun: true,
      plan: { perObject: [{ toInsert: 400 }, { toInsert: 12 }] },
      removeWith: `sandforge checkpoint replay --checkpoint ${CHECKPOINT} --target SB --remove`,
    };
    const realData =
      'refused (REPLAY_COPY_UNKNOWN): this sandbox checkpoint was taken before SandForge 1.81: ' +
      'replay it masked (--mask), or declare it holds no real data (--no-real-data).\n';
    let next: Partial<CommandRun> = { stdout: JSON.stringify(dry) };
    const { run } = scripts(() => next);
    const c = client(run);
    await c.initialized();

    const planned = await c.call('checkpoint_replay', {
      checkpoint: CHECKPOINT,
      target: 'SB',
      dryRun: true,
    });
    next = { code: 1, stderr: realData };
    const refused = await c.call('checkpoint_replay', {
      checkpoint: CHECKPOINT,
      target: 'SB',
      dryRun: true,
    });

    expect(textOf(planned)).toContain(
      'checkpoint_replay with the same parameters, dryRun: false, maxRecords: 412 and confirm ' +
        '"SB" creates them, once the person using you has agreed to it',
    );
    expect(textOf(planned)).toContain('--remove, named above, is checkpoint_replay_remove');
    expect(textOf(refused)).toContain("--mask, named above, is this tool's mask: true.");
    expect(textOf(refused)).toContain(
      '--no-real-data, named above, is no parameter of any tool: the declaration that a ' +
        "sandbox's checkpoint holds no real data is the person's, on a terminal",
    );
    expect(textOf(refused)).not.toContain('maxRecords: 412');
    await c.close();
  });

  it('names the parameters that give the required fields a replay leaves empty their values, and those of the objects a refusal of its storage names', async () => {
    // Run for real, the replay said "Declare them all, then load again", and
    // no parameter of this tool declared one: the agent was sent to a terminal.
    const said =
      '! replay:load:preview:error: the checkpoint leaves 2 required field(s) empty that the ' +
      'configuration does not cover. Nothing was written. Declare them all, then load again — ' +
      'records are never silently excluded:\n' +
      '- requiredFieldDefaults["Account.Region__c"]: a string for this required field [LOAD_CONFIG]\n' +
      '- requiredLookupPlaceholders["Contact.Desk__c"]: a placeholder (name + ' +
      'recordTypeDeveloperName) for this required lookup to Desk__c [LOAD_CONFIG]\n' +
      'a replay would be refused (FROZEN_STORAGE_EXCEEDED): the checkpoint’s records take about ' +
      '13 MB of data storage, and SB has 5 MB left of 5 MB. To replay part of it, name the ' +
      'objects to replay (--objects A,B) or leave some out (--exclude-object X); or free data ' +
      'storage in SB. Nothing was written.\n';
    const { run } = scripts(() => ({ code: 1, stderr: said }));
    const c = client(run);
    await c.initialized();

    const refused = await c.call('checkpoint_replay', {
      checkpoint: CHECKPOINT,
      target: 'SB',
      dryRun: true,
      objects: ['Account', 'Contact'],
      muteAutomation: true,
    });
    await c.close();

    const text = textOf(refused);
    expect(text).toContain("--objects, named above, is this tool's objects, by API name.");
    expect(text).toContain(
      "--exclude-object, named above, is this tool's excludedObjects, by API name.",
    );
    expect(text).toContain(
      'SB requires the fields LOAD_CONFIG names above, and the checkpoint leaves them empty. Ask ' +
        'the person using you for each value, then call checkpoint_replay again, its dry run ' +
        'first, with defaultValues: [{"object":"Account","field":"Region__c","value":"…"}] and ' +
        'placeholders: [{"object":"Contact","field":"Desk__c","name":"…"}].',
    );
    expect(text).not.toContain('--replay-config');
  });

  it('hands a replay the values it is given in a file of its run alone, which its line names, its log and its answer without one, and which goes once it has ended', async () => {
    const journalDir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-replay-'));
    const read: unknown[] = [];
    const logged: string[] = [];
    const ran: string[][] = [];
    let code = 0;
    const c = client(
      (_script, args) => {
        ran.push([...args]);
        const file = args[args.indexOf('--replay-config') + 1] ?? '';
        read.push(JSON.parse(readFileSync(file, 'utf8')));
        return Promise.resolve({
          code,
          stdout: '{"plan":{"perObject":[{"toInsert":3}]}}',
          stderr: '',
        });
      },
      { journalDir, log: (line) => logged.push(line) },
    );
    const replay = {
      checkpoint: CHECKPOINT,
      target: 'SB',
      defaultValues: [
        { object: 'Account', field: 'Region__c', value: 'EMEA' },
        { object: 'Account', field: 'Rank__c', value: 4 },
        { object: 'Account', field: 'Listed__c', value: false },
      ],
      placeholders: [
        { object: 'Contact', field: 'Desk__c', name: 'Unknown desk' },
        {
          object: 'Case',
          field: 'Team__c',
          name: 'Unknown team',
          recordTypeDeveloperName: 'Support',
          targetObjectApiName: 'Team__c',
        },
      ],
    };
    try {
      await c.initialized();
      const planned = await c.call('checkpoint_replay', { ...replay, dryRun: true });
      // Refused by the org part way: the file goes whatever the exit code.
      code = 1;
      const refused = await c.call('checkpoint_replay', {
        ...replay,
        dryRun: false,
        maxRecords: 3,
        confirm: 'SB',
      });

      const config = {
        requiredFieldDefaults: {
          'Account.Region__c': 'EMEA',
          'Account.Rank__c': 4,
          'Account.Listed__c': false,
        },
        requiredLookupPlaceholders: {
          'Contact.Desk__c': { name: 'Unknown desk' },
          'Case.Team__c': {
            name: 'Unknown team',
            recordTypeDeveloperName: 'Support',
            targetObjectApiName: 'Team__c',
          },
        },
      };
      expect(read).toEqual([config, config]);
      expect(ran.map((args) => args.includes('--dry-run'))).toEqual([true, false]);
      expect(readdirSync(join(journalDir, 'mcp-runs')).filter((n) => n.includes('config'))).toEqual(
        [],
      );
      expect(logged.some((line) => line.includes('--replay-config'))).toBe(true);
      for (const said of [...logged, textOf(planned), textOf(refused)]) {
        expect(said).not.toContain('EMEA');
        expect(said).not.toContain('Unknown desk');
      }
      expect(textOf(planned)).toContain(
        'checkpoint_replay with the same parameters, dryRun: false',
      );
    } finally {
      await c.close();
      rmSync(journalDir, { recursive: true, force: true });
    }
  });

  it('refuses a replay a field given two values, and a verification given any, before any script runs', async () => {
    const { ran, run } = scripts();
    const c = client(run);
    await c.initialized();
    const replay = { checkpoint: CHECKPOINT, target: 'SB' };
    const region = { object: 'Account', field: 'Region__c', value: 'EMEA' };
    const desk = { object: 'Contact', field: 'Desk__c', name: 'Unknown desk' };

    const twice = await c.call('checkpoint_replay', {
      ...replay,
      dryRun: true,
      defaultValues: [region, { ...region, value: 'APAC' }],
      placeholders: [desk, desk],
    });
    const verified = await c.call('checkpoint_replay', {
      ...replay,
      verify: true,
      defaultValues: [region],
      placeholders: [desk],
    });
    await c.close();

    for (const result of [twice, verified]) {
      expect(result.structuredContent).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
    }
    expect(textOf(twice)).toContain('Account.Region__c is given twice: give it once');
    expect(textOf(twice)).toContain('Contact.Desk__c is given twice: give it once');
    expect(textOf(verified)).toContain('defaultValues goes with a replay or its dry run');
    expect(textOf(verified)).toContain('placeholders goes with a replay or its dry run');
    expect(ran).toEqual([]);
  });

  it('refuses the removal of a replay this server still runs into its target, naming its run, and previews it all the same', async () => {
    const journalDir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-replay-'));
    const ran: string[][] = [];
    // The replay goes on until it is stopped, as one past its call's hold does.
    const run: CommandRunner = (_script, args, signal) => {
      ran.push([...args]);
      if (!args.includes('--max-records')) {
        return Promise.resolve({ code: 0, stdout: '{}', stderr: '' });
      }
      return new Promise((done) => {
        signal.addEventListener('abort', () => done({ code: 130, stdout: '', stderr: '' }));
      });
    };
    const c = client(run, { journalDir, holdMs: 0 });
    try {
      await c.initialized();
      const replaying = await c.call('checkpoint_replay', {
        checkpoint: CHECKPOINT,
        target: 'SB',
        dryRun: false,
        maxRecords: 3,
        confirm: 'SB',
      });
      const handle = (replaying.structuredContent.running as { run: string }).run;

      const refused = await c.call('checkpoint_replay_remove', {
        checkpoint: CHECKPOINT,
        target: 'SB',
        confirm: 'SB',
      });
      const previewed = await c.call('checkpoint_replay_remove', {
        checkpoint: CHECKPOINT,
        target: 'SB',
        preview: true,
      });

      expect(refused).toMatchObject({
        isError: true,
        structuredContent: { refusal: { code: 'RUN_UNDER_WAY' } },
      });
      expect(textOf(refused)).toContain(`run_stop with run "${handle}" stops it`);
      expect(previewed.isError).toBe(false);
      expect(ran.filter((args) => args.includes('--remove'))).toEqual([
        ['replay', '--checkpoint', CHECKPOINT, '--target', 'SB', '--remove', '--preview', '--json'],
      ]);
    } finally {
      await c.close();
      rmSync(journalDir, { recursive: true, force: true });
    }
  });

  it('previews a removal of a replay without confirm, and removes with --yes once confirmed', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    await c.call('checkpoint_replay_remove', {
      checkpoint: CHECKPOINT,
      target: 'SB',
      preview: true,
      sweep: true,
    });
    await c.call('checkpoint_replay_remove', {
      checkpoint: 'Before UAT',
      from: 'DEV',
      target: 'SB',
      confirm: 'SB',
      includeChanged: true,
      muteAutomation: true,
      acceptAutomation: true,
    });

    expect(ran).toEqual([
      {
        script: 'sandforge-checkpoint',
        args: [
          'replay',
          '--checkpoint',
          CHECKPOINT,
          '--target',
          'SB',
          '--remove',
          '--preview',
          '--sweep',
          '--json',
        ],
      },
      {
        script: 'sandforge-checkpoint',
        args: [
          'replay',
          '--checkpoint',
          'Before UAT',
          '--from',
          'DEV',
          '--target',
          'SB',
          '--remove',
          '--include-changed',
          '--mute-automation',
          '--accept-automation',
          '--yes',
          '--json',
        ],
      },
    ]);
    await c.close();
  });

  it('hands the removal of a replay the flags of its sweep: what came late, what is tied to nothing, and its list, which deletes nothing and takes no confirm', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    const listed = await c.call('checkpoint_replay_remove', {
      checkpoint: CHECKPOINT,
      target: 'SB',
      sweepList: true,
      sweepLate: true,
      sweepUntied: true,
    });
    const removed = await c.call('checkpoint_replay_remove', {
      checkpoint: CHECKPOINT,
      target: 'SB',
      confirm: 'SB',
      sweep: true,
      sweepLate: true,
      sweepUntied: true,
    });
    // As the command refuses them, before any script runs.
    const refused = {
      lateAlone: await c.call('checkpoint_replay_remove', {
        checkpoint: CHECKPOINT,
        target: 'SB',
        confirm: 'SB',
        sweepLate: true,
      }),
      sweepAndList: await c.call('checkpoint_replay_remove', {
        checkpoint: CHECKPOINT,
        target: 'SB',
        sweep: true,
        sweepList: true,
      }),
      previewAndList: await c.call('checkpoint_replay_remove', {
        checkpoint: CHECKPOINT,
        target: 'SB',
        preview: true,
        sweepList: true,
      }),
    };

    expect(listed.isError).toBe(false);
    expect(removed.isError).toBe(false);
    expect(ran.map((each) => each.args)).toEqual([
      [
        'replay',
        '--checkpoint',
        CHECKPOINT,
        '--target',
        'SB',
        '--remove',
        '--sweep-list',
        '--sweep-late',
        '--sweep-untied',
        '--json',
      ],
      [
        'replay',
        '--checkpoint',
        CHECKPOINT,
        '--target',
        'SB',
        '--remove',
        '--sweep',
        '--sweep-late',
        '--sweep-untied',
        '--yes',
        '--json',
      ],
    ]);
    for (const [why, result] of Object.entries(refused)) {
      expect(result.structuredContent, why).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
    }
    expect(textOf(refused.lateAlone)).toContain('sweepLate goes with sweep, or with sweepList');
    expect(textOf(refused.sweepAndList)).toContain('sweep deletes and sweepList only lists');
    expect(textOf(refused.previewAndList)).toContain('preview deletes nothing');
    await c.close();
  });

  it('names the parameter each flag of its sweep stands for, as the removal of the replay names them', async () => {
    // What the removal says of what its sweep kept, relayed by this server.
    const relayed = process.env[RELAYED_BY_VARIABLE];
    process.env[RELAYED_BY_VARIABLE] = 'sandforge mcp';
    let said: string;
    try {
      said =
        `  Task: 1 made late — ${sweepOptionWords('--sweep-late')} takes them\n` +
        `  Contact: 2 tied to nothing of the replay — ${sweepOptionWords('--sweep-untied')} ` +
        'takes them\n' +
        `  run ${sweepOptionWords('--sweep-list')} to see what\n`;
    } finally {
      if (relayed === undefined) delete process.env[RELAYED_BY_VARIABLE];
      else process.env[RELAYED_BY_VARIABLE] = relayed;
    }
    const { run } = scripts(() => ({ stdout: '{}', stderr: said }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('checkpoint_replay_remove', {
      checkpoint: CHECKPOINT,
      target: 'SB',
      preview: true,
      sweep: true,
    });

    expect(textOf(result)).toContain("--sweep-late, named above, is this tool's sweepLate: true.");
    expect(textOf(result)).toContain(
      "--sweep-untied, named above, is this tool's sweepUntied: true.",
    );
    expect(textOf(result)).toContain(
      "--sweep-list, named above, is this tool's sweepList: true: it lists what the sweep would " +
        'delete, and deletes nothing.',
    );
    await c.close();
  });

  it('lists with the checkpoints of an org the replays into it, each with the call that takes it back, and the dry run that replays a checkpoint that no longer rewinds it', async () => {
    const list = [
      {
        id: CHECKPOINT,
        name: 'Before UAT',
        valid: false,
        why: 'refreshed',
        replayWith: `sandforge checkpoint replay --checkpoint ${CHECKPOINT} --target DEV --dry-run`,
      },
      { id: 'ck-20261102-110000-e5f6', name: 'Later', valid: true },
    ];
    const replays = [
      {
        checkpointId: CHECKPOINT,
        sourceOrganizationId: '00D000000000001AAA',
        target: { organizationId: '00D000000000002AAA', name: 'DEV' },
        inPlace: 412,
        inPlaceByObject: [{ objectApiName: 'Account', records: 412 }],
        removeWith: `sandforge checkpoint replay --checkpoint ${CHECKPOINT} --target DEV --remove`,
      },
      {
        checkpointId: 'ck-20261020-110000-a1b2',
        sourceOrganizationId: '00D000000000001AAA',
        target: { organizationId: '00D000000000002AAA', name: 'DEV' },
        inPlace: 0,
        inPlaceByObject: [],
        removed: true,
        removeWith:
          'sandforge checkpoint replay --checkpoint ck-20261020-110000-a1b2 --target DEV --remove',
      },
    ];
    const { ran, run } = scripts((_script, args) => ({
      stdout: JSON.stringify(args[0] === 'list' ? list : replays),
    }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('checkpoint_list', { org: 'DEV' });

    expect(ran.map((each) => each.args)).toEqual([
      ['list', '--org', 'DEV', '--json'],
      ['replays', '--target', 'DEV', '--json'],
    ]);
    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({ exitCode: 0, answer: list, replays });
    expect(textOf(result)).toContain(
      `checkpoint "${CHECKPOINT}" no longer rewinds its org, and replays into another: ` +
        `checkpoint_replay with checkpoint "${CHECKPOINT}", target "DEV" and dryRun: true says ` +
        'what it would create there.',
    );
    expect(textOf(result)).toContain(
      '2 replay(s) into DEV kept on this machine, 1 of them with records still there (replays):',
    );
    expect(textOf(result)).toContain(
      `checkpoint_replay_remove with checkpoint "${CHECKPOINT}" and target "DEV" deletes them`,
    );
    expect(textOf(result)).not.toContain('ck-20261020-110000-a1b2" and target');
    await c.close();
  });
});

describe('sandforge-mcp: the plan of a pipeline', () => {
  it('runs pipeline plan with what the run it plans would be given, and never runs one', async () => {
    const { ran, run } = scripts(() => ({ stdout: '{}' }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('pipeline_plan', {
      file: '/repo/nightly.sandforge-pipeline.json',
      acceptOrgs: [{ key: 'reg-dev', organizationId: '00D000000000003AAA' }],
      vars: [{ name: 'env', value: 'uat 2' }],
      varEnvs: [{ name: 'token', env: 'NIGHTLY_TOKEN' }],
      approve: ['Go?'],
      store: '/repo/.pipeline-store',
    });
    const refusals = [
      await c.call('pipeline_plan', {
        file: '/repo/nightly.sandforge-pipeline.json',
        orgs: { 'reg-dev': 'PROD' },
      }),
      await c.call('pipeline_plan', {
        file: '/repo/nightly.sandforge-pipeline.json',
        dryRun: true,
      }),
      await c.call('pipeline_plan', {
        file: '/repo/nightly.sandforge-pipeline.json',
        vars: [{ name: 'a=b', value: 'c' }],
      }),
    ];

    expect(ran).toEqual([
      {
        script: 'sandforge-pipeline',
        args: [
          'plan',
          '--file',
          '/repo/nightly.sandforge-pipeline.json',
          '--accept-org',
          'reg-dev=00D000000000003AAA',
          '--var',
          'env=uat 2',
          '--var-env',
          'token=NIGHTLY_TOKEN',
          '--approve',
          'Go?',
          '--store',
          '/repo/.pipeline-store',
          '--json',
        ],
      },
    ]);
    expect(textOf(result)).toContain(
      "No tool runs a pipeline: its run is the person's, on a terminal, pnpm exec tsx " +
        'packages/extension/cli/sandforge-pipeline.ts run --file /repo/nightly.sandforge-pipeline.json ' +
        '--dry-run first',
    );
    for (const refused of refusals) {
      expect(refused.structuredContent).toMatchObject({ refusal: { code: 'ARGUMENTS' } });
    }
    expect(textOf(refusals[0] as CallResult)).toContain(
      'pipeline_plan plans the orgs the file names, each by its alias in the file',
    );
    expect(textOf(refusals[1] as CallResult)).toContain('no tool runs a pipeline');
    expect(TOOLS.map((t) => t.definition.name)).not.toContain('pipeline_run');
    await c.close();
  });

  it('takes an org whose Organization Id changed by the alias its refusal names, as --accept-org does, and says so', async () => {
    const answer = {
      pipeline: { id: 'pipe-1', name: 'Nightly' },
      plan: true,
      orgs: [],
      steps: [],
      refusals: [
        {
          code: 'ORG_MOVED',
          message: 'UAT answers with another Organization Id than the file says.',
          wayOut: 'run again with --accept-org UAT=00D000000000004AAA once you checked it.',
        },
      ],
      notes: [],
      exit: 2,
    };
    const { ran, run } = scripts(() => ({ code: 2, stdout: JSON.stringify(answer) }));
    const c = client(run);
    await c.initialized();

    const refused = await c.call('pipeline_plan', {
      file: '/repo/nightly.sandforge-pipeline.json',
    });
    await c.call('pipeline_plan', {
      file: '/repo/nightly.sandforge-pipeline.json',
      acceptOrgs: [{ key: 'UAT', organizationId: '00D000000000004AAA' }],
    });

    const acceptOrgs = (
      TOOLS.find((t) => t.definition.name === 'pipeline_plan')?.definition.inputSchema
        .properties as Record<string, { description?: string }>
    ).acceptOrgs;
    expect(acceptOrgs?.description).toContain(
      'the org by its alias, or by its key in the file, and the Id the plan said',
    );
    expect(textOf(refused)).toContain(
      "--accept-org, named above, is this tool's acceptOrgs: the org by its alias, or by its " +
        'key in the file, and the Organization Id taken for it',
    );
    expect(ran[1]?.args).toContain('UAT=00D000000000004AAA');
    await c.close();
  });

  it('answers a plan that refuses as the report it is, in its words, each flag its refusals name read as the parameter it stands for, and says the plan had no terminal', async () => {
    const answer = {
      pipeline: { id: 'pipe-1', name: 'Nightly' },
      plan: true,
      orgs: [],
      steps: [
        { name: 'Go?', type: 'approval', fate: 'refused' },
        { name: 'Load', type: 'seed', fate: 'refused' },
      ],
      refusals: [
        {
          code: 'APPROVAL_NO_TERMINAL',
          step: 'Go?',
          message: 'Approval step "Go?" has no one to ask: this run has no terminal.',
          wayOut: 'run it in a terminal, or add --approve "Go?".',
        },
        {
          code: 'PRODUCTION_TARGET',
          message: 'Step "Load" writes to PRD, a production org.',
          wayOut: 'point the step at a sandbox; or map reg-prd to one with --org.',
        },
      ],
      notes: [],
      exit: 2,
    };
    const { run } = scripts(() => ({
      code: 2,
      stdout: JSON.stringify(answer),
      stderr: 'Pipeline "Nightly" (2 steps), exported from SandForge 1.81.0 on 2026-11-20 UTC.\n',
    }));
    const c = client(run);
    await c.initialized();

    const result = await c.call('pipeline_plan', { file: 'nightly.sandforge-pipeline.json' });

    expect(result.isError).toBe(false);
    expect(result.structuredContent).toMatchObject({ exitCode: 2, answer });
    expect(textOf(result)).toContain('exit 2: the plan refuses: a run would be refused');
    expect(textOf(result)).toContain("--approve, named above, is this tool's approve");
    expect(textOf(result)).toContain(
      '--org, named above, is no parameter of pipeline_plan, which plans the aliases the file names',
    );
    expect(textOf(result)).toContain('This plan had no terminal: an Approval step it says');
    await c.close();
  });
});

describe('sandforge-mcp: an answer past what an agent’s context takes', () => {
  /** A dry run of a clone of the whole of a test org, as a live gate kept it, every record planned. */
  const kept = readFileSync(join(__dirname, 'testing', 'allDryRuns.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map(
      (line) =>
        JSON.parse(line) as { name: string; answer: Record<string, unknown>; stderr: string },
    )
    .find((run) => run.name === 'every record');
  if (!kept) throw new Error('testing/allDryRuns.jsonl holds no dry run of every record');
  const leftOut = (kept.answer.wholeOrg as { leftOut: { objects: unknown[] } }).leftOut.objects;
  const bytes = (text: string) => Buffer.byteLength(text);

  it('answers a plan of the whole org cut to the budget, its plan and question whole, and answer_read reads the rest', async () => {
    const journalDir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-cut-'));
    try {
      const { ran, run } = scripts(() => ({
        stdout: `${JSON.stringify(kept.answer, null, 2)}\n`,
        stderr: kept.stderr,
      }));
      const c = client(run, { journalDir });
      await c.initialized();

      const result = await c.call('clone_org_plan', { source: 'SRC', target: 'SB' });

      const [text, json] = result.content.map((each) => each.text);
      expect(bytes(text ?? '')).toBeLessThanOrEqual(TEXT_BUDGET);
      expect(bytes(json ?? '')).toBeLessThanOrEqual(STRUCTURED_BUDGET);
      expect(json).toBe(JSON.stringify(result.structuredContent));
      const structured = result.structuredContent as {
        plan?: { id: string; question?: string; records: number };
        answer: { wholeOrg: { question: string; leftOut: { objects: unknown } } };
        cut: { answer: string; file: string; at: Array<{ path: string; count: number }> };
      };
      const question = (kept.answer.wholeOrg as { question: string }).question;
      expect(structured.plan).toMatchObject({
        question,
        records: (kept.answer.writePlan as { totalRows: number }).totalRows,
      });
      expect(structured.answer.wholeOrg.question).toBe(question);
      expect(text).toContain(
        `Its question, which a terminal would ask before the first write: ${question}`,
      );
      expect(text).toContain(
        `clone_org with plan "${structured.plan?.id}" and confirm "SB" writes it`,
      );
      expect(structured.answer.wholeOrg.leftOut.objects).toMatchObject({
        count: leftOut.length,
        truncated: true,
      });
      expect(structured.cut.answer).toMatch(/^mr-\d{8}-\d{6}-[a-z0-9]{4}$/);
      expect(structured.cut.file).toBe(
        join(journalDir, 'mcp-runs', `${structured.cut.answer}.answer.json`),
      );
      if (process.platform !== 'win32') {
        expect(statSync(structured.cut.file).mode & 0o777).toBe(0o600);
      }

      const items: unknown[] = [];
      let offset: number | undefined = 0;
      while (offset !== undefined) {
        const slice = await c.call('answer_read', {
          answer: structured.cut.answer,
          path: '/answer/wholeOrg/leftOut/objects',
          offset,
        });
        expect(slice.isError, textOf(slice)).toBe(false);
        expect(bytes(slice.content[1]?.text ?? '')).toBeLessThanOrEqual(STRUCTURED_BUDGET);
        items.push(...(slice.structuredContent.slice as unknown[]));
        offset = slice.structuredContent.next as number | undefined;
      }
      expect(items).toEqual(leftOut);
      // answer_read runs no script: the dry run alone ran.
      expect(ran).toHaveLength(1);
      await c.close();
    } finally {
      rmSync(journalDir, { recursive: true, force: true });
    }
  });

  it('answers an answer that fits as it was, keeping nothing', async () => {
    const journalDir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-cut-'));
    try {
      const c = client(scripts(() => ({ stdout: '{"result":{"successCount":3}}' })).run, {
        journalDir,
      });
      await c.initialized();

      const result = await c.call('clone_record', {
        source: 'SRC',
        target: 'SB',
        recordId: '001000000000001AAA',
        dryRun: true,
      });

      expect(result.structuredContent).toEqual({
        exitCode: 0,
        answer: { result: { successCount: 3 } },
      });
      expect(existsSync(join(journalDir, 'mcp-runs'))).toBe(false);
      await c.close();
    } finally {
      rmSync(journalDir, { recursive: true, force: true });
    }
  });

  it('refuses to read an answer no call kept, running no script', async () => {
    const journalDir = mkdtempSync(join(tmpdir(), 'sandforge-mcp-cut-'));
    try {
      const { ran, run } = scripts();
      const c = client(run, { journalDir });
      await c.initialized();

      const read = await c.call('answer_read', {
        answer: 'mr-20261205-101500-abcd',
        path: 'lines',
      });
      const badPath = await c.call('answer_read', {
        answer: 'mr-20261205-101500-abcd',
        path: 'answer.wholeOrg',
      });

      expect(read).toMatchObject({
        isError: true,
        structuredContent: { refusal: { code: 'ANSWER_UNKNOWN' } },
      });
      expect(textOf(read)).toContain('A call keeps its whole answer only when it answered it cut');
      expect(badPath).toMatchObject({
        isError: true,
        structuredContent: { refusal: { code: 'ARGUMENTS' } },
      });
      expect(ran).toEqual([]);
      await c.close();
    } finally {
      rmSync(journalDir, { recursive: true, force: true });
    }
  });
});
