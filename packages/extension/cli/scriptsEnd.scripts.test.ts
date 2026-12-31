import { spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writePipelineFile } from '@sandforge/shared';
import { nodeSyncRunCreations } from '../src/modules/sync/SyncRunCreations.js';
import { paced } from '../src/test/runnerPace.js';
import { TOOLS, type Tool } from './sandforge.js';
import { freezeDataset } from './testing/frozenDataset.js';

/*
 * Every command run as a CI step runs it, in a process of its own under tsx's
 * loader, with an org it does not get to use: nothing listens where the org
 * is, the org takes the session no longer, or a call is cut as its answer
 * comes, the first or those after it. Each says so and ends: a connection
 * still open, a timer of a call given up or a wait before a new try would keep
 * a job there, its answer read. And each says it in a sentence, never by the
 * frames of a stack.
 *
 * No sf is on the PATH but the test's own, and the home is the test's: no org
 * is reached, and nothing of the machine's is read.
 */

const EXTENSION = resolve(__dirname, '..');
/** How long a command has to answer: tsx starting it on a loaded runner, and the tries of a call. */
const ANSWERS_WITHIN = paced(90_000);
/** How long it has to end once it has written the last of its answer. */
const ENDS_WITHIN = paced(20_000);
/** How many commands run at once: those whose org is unreachable wait, most of their time, for their next try. */
const AT_ONCE = 6;

/** What stands in the way of a command's org. */
const SITUATIONS = {
  unreachable: 'its org at a port nothing listens on',
  ended: 'its org refusing the session',
  cut: 'its calls cut as their answer comes',
  'cut-later': 'its calls cut once it has said what it is, read in a terminal',
} as const;
type Situation = keyof typeof SITUATIONS;

/** Those a line asks no `--json` of: what it says then is on stderr and stdout, in words. */
const IN_WORDS: ReadonlySet<Situation> = new Set(['cut-later']);

/** The exit code of a command that did not get to use its org: 1, but where its table says another. */
const EXIT: Readonly<Partial<Record<Tool, number>>> = {
  // What it plans is refused before its first step.
  pipeline: 2,
  // The server answered its client, which then left.
  mcp: 0,
};
/** Those whose code says something else once their org has said what it is. */
const EXIT_LATER: Readonly<Partial<Record<Tool, number>>> = {
  // Its plan is made, and names the resource that could not be read as blocked.
  env: 0,
};

/** What one run of a command came to. */
interface Ended {
  code: number | null;
  stdout: string;
  stderr: string;
  /** What held it, when it did not end by itself. */
  held?: string;
}

let folder: string;
let home: string;
let server: Server | undefined;
/** The folder of the test's sf, for each situation. */
const bins = {} as Record<Situation, string>;
/** The files the lines below name. */
let files: Record<'config' | 'env' | 'frozen' | 'pipeline', string>;

/** The line of each command that reads its org first; `mcp` is asked for it by its client. */
function lineOf(tool: Tool, situation: Situation): readonly string[] {
  const pair = ['--source', 'SRC', '--target', 'DEV'];
  const lines: Readonly<Record<Tool, readonly string[]>> = {
    audit: ['--org', 'DEV', '--left', '--recount'],
    autopilot: [...pair, '--object', 'Account', '--dry-run'],
    backup: ['--org', 'DEV', '--object', 'Account'],
    checkpoint: ['take', '--org', 'DEV', '--name', 'baseline'],
    cleanup: ['--target', 'DEV', '--since', 'today', '--dry-run'],
    clone: ['--record', '001000000000001AAA', ...pair, '--dry-run'],
    compare: [...pair, '--type', 'ApexClass'],
    dataops: [
      ...['anonymize', '--org', 'DEV', '--object', 'Contact'],
      ...['--template', 'tpl-gdpr-standard', '--dry-run'],
    ],
    empty: ['--target', 'DEV', '--objects', 'Contact', '--dry-run'],
    env: ['plan', '--file', files.env, '--org', 'DEV'],
    frozen: ['load', '--config', files.frozen, '--target', 'DEV', '--dry-run'],
    mcp: [],
    monitor: ['--org', 'DEV', '--op', 'api-usage'],
    pipeline: ['plan', '--file', files.pipeline],
    seed: ['--target', 'DEV', '--template', 'prebuilt-minimal-demo', '--dry-run'],
    sync: [...pair, '--object', 'Account', '--dry-run'],
    users: ['plan', '--org', 'DEV', '--config', files.config],
  };
  return tool === 'mcp' || IN_WORDS.has(situation) ? lines[tool] : [...lines[tool], '--json'];
}

/** What a client of the server says: who it is, then a call that reads the org. */
const ASKED = [
  {
    method: 'initialize',
    params: {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'test', version: '0' },
    },
  },
  {
    method: 'tools/call',
    params: {
      name: 'seed_run',
      arguments: { org: 'DEV', template: 'prebuilt-minimal-demo', dryRun: true },
    },
  },
].map((message, at) => `${JSON.stringify({ jsonrpc: '2.0', id: at + 1, ...message })}\n`);

/** Run `tool` in `situation` to its end, or until it has kept its process past the bounds above. */
function run(tool: Tool, situation: Situation): Promise<Ended> {
  return new Promise((done, failed) => {
    const env: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(process.env)) {
      if (!/^path$/i.test(name)) env[name] = value;
    }
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', join(__dirname, `sandforge-${tool}.ts`), ...lineOf(tool, situation)],
      {
        cwd: EXTENSION,
        env: {
          ...env,
          PATH: bins[situation],
          HOME: home,
          USERPROFILE: home,
          SANDFORGE_JOURNAL_DIR: join(home, '.sandforge'),
          SANDFORGE_FROZEN_SALT: 'a salt of the test, long enough to be one',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    let stdout = '';
    let stderr = '';
    let held: string | undefined;
    const kill = (why: string): void => {
      held = why;
      child.kill('SIGKILL');
    };
    let waiting = setTimeout(() => kill('gave no answer'), ANSWERS_WITHIN);
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
      const answers = stdout.split('\n').length - 1;
      // The server has more to say until its client's last question is answered.
      if (tool === 'mcp' && answers < ASKED.length) {
        // An answer comes in as many pieces as the pipe makes of it.
        if (answers === asked) child.stdin.write(ASKED[asked++] ?? '');
        return;
      }
      child.stdin.end();
      clearTimeout(waiting);
      waiting = setTimeout(() => kill('had answered, and did not end'), ENDS_WITHIN);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    // Nobody at the terminal of the others; the server is told who asks.
    let asked = 0;
    if (tool === 'mcp') child.stdin.write(ASKED[asked++] ?? '');
    else child.stdin.end();
    // One that ended reads nothing more: how it ended is what is looked at.
    child.stdin.on('error', () => undefined);
    child.once('error', failed);
    child.once('close', (code) => {
      clearTimeout(waiting);
      done({ code, stdout, stderr, ...(held !== undefined ? { held } : {}) });
    });
  });
}

const COMMANDS = Object.keys(TOOLS) as Tool[];
const PLAYED = (Object.keys(SITUATIONS) as Situation[]).flatMap((situation) =>
  COMMANDS.map((tool) => ({ tool, situation })),
);
/** Long enough for each to run to its bounds. */
const ALL_WITHIN =
  Math.ceil(PLAYED.length / AT_ONCE) * (ANSWERS_WITHIN + ENDS_WITHIN) + paced(60_000);

const ended = new Map<string, Ended>();
const keyOf = (tool: Tool, situation: Situation): string => `${tool} ${situation}`;

/** A stand-in for sf that knows SRC and DEV, both at `instanceUrl`, each by a session of its own. */
function standInFor(situation: Situation, instanceUrl: string): string {
  const bin = join(folder, `sf-${situation}`);
  mkdirSync(bin);
  writeFileSync(
    join(bin, 'sf'),
    '#!/bin/sh\ncase "$*" in *DEV*) n=2; org=DEV ;; *) n=1; org=SRC ;; esac\ncase "$*" in\n' +
      '*show-access-token*)\n' +
      'printf \'%s%s%s\\n\' \'{"status":0,"result":{"accessToken":"token-\' "$org" \'"}}\' ;;\n*)\n' +
      'printf \'%s%s%s\\n\' \'{"status":0,"result":{"id":"00D00000000000\' "$n" \'AAA",' +
      `"instanceUrl":"${instanceUrl}","username":"user@example.invalid",` +
      '"connectedStatus":"Connected"}}\' ;;\nesac\n',
  );
  chmodSync(join(bin, 'sf'), 0o755);
  return bin;
}

/** Write what the lines name: an environment, a dataset, a pipeline, users, and a run the audit reads again. */
async function writeFiles(): Promise<void> {
  const at = (name: string): string => join(folder, name);
  files = {
    config: at('users.json'),
    env: at('sandforge.yaml'),
    frozen: at('frozen.json'),
    pipeline: at('nightly.sandforge-pipeline.json'),
  };
  writeFileSync(files.config, '{"users":[{"username":"qa@example.invalid","email":"keep"}]}');
  writeFileSync(
    files.env,
    'version: 1\nname: ends\ntargets:\n  kinds: [sandbox]\n  sandboxes: [00D000000000002AAA]\n' +
      'resources:\n  crm:\n    kind: seed\n    template: prebuilt-minimal-demo\n',
  );
  const datasetDir = await freezeDataset(at('dataset'), {
    accounts: 1,
    perAccount: 1,
    mark: 'ends',
  });
  writeFileSync(
    files.frozen,
    JSON.stringify({
      rootObject: 'Account',
      axes: [],
      edgeCases: [],
      sasDir: at('sas'),
      datasetDir,
    }),
  );
  const written = writePipelineFile({
    exportedAt: '2026-11-20T10:00:00.000Z',
    sandforgeVersion: '1.81.0',
    pipeline: {
      id: 'pipe-nightly',
      name: 'Nightly',
      description: '',
      steps: [
        {
          id: 'step-1',
          name: 'Fill',
          type: 'seed',
          config: { templateId: 'prebuilt-minimal-demo', targetOrgId: 'dev' },
          continueOnError: false,
        },
      ],
      variables: [],
      tags: [],
    },
    schedule: null,
    orgs: {
      dev: { alias: 'DEV', organizationId: '00D000000000002AAA', kind: 'sandbox', staging: false },
    },
    syncConfigs: {},
    seedTemplates: {},
    maskingTemplates: {},
    settings: {},
    notes: [],
  });
  if (!written.ok) throw new Error(JSON.stringify(written.issues));
  writeFileSync(files.pipeline, written.text);
  const recorder = nodeSyncRunCreations(join(home, '.sandforge')).recorder({
    runId: 'run-1',
    configId: 'sandforge-sync',
    configName: 'Accounts',
    sourceOrgId: '00D000000000001AAA',
    targetOrgId: '00D000000000002AAA',
    targetAlias: 'DEV',
  });
  recorder.note('Account', ['001000000000009AAA']);
  await recorder.end({ status: 'success' });
  await recorder.flush();
}

describe.skipIf(process.platform === 'win32')('every command, once it has answered', () => {
  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), 'sandforge-scripts-end-'));
    home = join(folder, 'home');
    mkdirSync(home);
    await writeFiles();
    const listening = createServer((request, response) => {
      const asked = decodeURIComponent(request.url ?? '');
      if (
        asked.startsWith('/cut-later/') &&
        /\bFROM Organization\b/.test(asked.replace(/\+/g, ' '))
      ) {
        const n = request.headers.authorization?.includes('DEV') === true ? 2 : 1;
        const attributes = { type: 'Organization', url: '' };
        const record = { attributes, Id: `00D00000000000${n}AAA`, IsSandbox: true };
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ totalSize: 1, done: true, records: [record] }));
        return;
      }
      if (asked.startsWith('/cut')) {
        // Half of an answer, then nothing: the connection is closed under it.
        response.writeHead(200, { 'content-type': 'application/json', 'content-length': '4096' });
        response.write('{"totalSize":1,"done":true,"records":[', () => request.socket.destroy());
        return;
      }
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end('[{"message":"Session expired or invalid","errorCode":"INVALID_SESSION_ID"}]');
    });
    server = listening;
    await new Promise<void>((ready) => listening.listen(0, '127.0.0.1', ready));
    const url = `http://127.0.0.1:${(listening.address() as AddressInfo).port}`;
    bins.unreachable = standInFor('unreachable', 'https://127.0.0.1:9');
    bins.ended = standInFor('ended', url);
    bins.cut = standInFor('cut', `${url}/cut`);
    bins['cut-later'] = standInFor('cut-later', `${url}/cut-later`);
    let next = 0;
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (let played = PLAYED[next++]; played !== undefined; played = PLAYED[next++]) {
          ended.set(keyOf(played.tool, played.situation), await run(played.tool, played.situation));
        }
      }),
    );
  }, ALL_WITHIN);

  afterAll(() => {
    server?.closeAllConnections();
    server?.close();
    rmSync(folder, { recursive: true, force: true });
  });

  it.each(PLAYED.map(({ tool, situation }) => [tool, SITUATIONS[situation], situation] as const))(
    'sandforge %s ends, %s',
    (tool, _said, situation) => {
      const ran = ended.get(keyOf(tool, situation));
      expect(ran).toBeDefined();
      if (ran === undefined) return;
      const { code, held, stdout, stderr } = ran;
      expect(held, `${stdout}\n${stderr}`).toBeUndefined();
      const later = situation === 'cut-later' ? EXIT_LATER[tool] : undefined;
      expect(code, stderr).toBe(later ?? EXIT[tool] ?? 1);
      // One sentence for whoever reads it, on either stream: no frame of a stack.
      expect(`${stdout}\n${stderr}`).not.toMatch(/\bFATAL\b|^\s*(?:\\n)?\s+at \S/m);
      if (IN_WORDS.has(situation)) {
        expect(`${stdout}${stderr}`.trim()).not.toBe('');
        return;
      }
      // Its whole answer, not the start of one.
      const answers = tool === 'mcp' ? stdout.trimEnd().split('\n') : [stdout];
      expect(answers).toHaveLength(tool === 'mcp' ? ASKED.length : 1);
      for (const answer of answers) expect(() => JSON.parse(answer) as unknown).not.toThrow();
      // The org's own words end on a full stop, some of them: one is enough.
      expect(stderr).not.toMatch(/[^.]\.\.(?:\s|$)/);
    },
  );
});
