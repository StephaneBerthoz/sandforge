import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Readable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { spawnRunner } from './scriptRunner.js';
import { paced } from '../src/test/runnerPace.js';

/*
 * A script's answer read through a pipe, as `sandforge-env`, the MCP server
 * and a CI step read it: a real process, run under tsx's loader as the
 * scripts run, that writes more than a pipe takes at once and ends with
 * `process.exit()`, as every script does.
 */

const PROBE = join(__dirname, 'testing', 'bigOutput.ts');
const SILENT_TARGET = join(__dirname, 'testing', 'silentRunUser.ts');
/** Past the 64 KB a pipe takes at once: a checkpoint's estimate of an org of 200 objects is about 190 KB. */
const SIZE = 300_000;
/** Past what a pipe and the stream that reads it hold together, on any system: nothing reads it until its writer is gone. */
const PAST_EVERY_BUFFER = 8_000_000;
/** Long enough for tsx to start on a loaded Windows runner. */
const STARTS_WITHIN = paced(120_000);

let inherited: string[];

beforeEach(() => {
  inherited = process.execArgv;
  process.execArgv = ['--import', 'tsx'];
});

afterEach(() => {
  process.execArgv = inherited;
});

/** The probe's stdout, read through a pipe as it is written. */
async function readThroughPipe(): Promise<string> {
  const run = spawnRunner({ scriptPath: () => PROBE });
  const ran = await run('sandforge-seed', ['whole', String(SIZE)], new AbortController().signal);
  expect(ran.code).toBe(0);
  return ran.stdout;
}

/**
 * How much of the probe's stdout, its output left as Node gives it, is there
 * to read once it has ended. Read as it was written, a reader quicker than
 * the writer had it whole on a loaded machine.
 */
async function leftInThePipe(): Promise<number> {
  const child = spawn(
    process.execPath,
    [...process.execArgv, PROBE, 'loose', String(PAST_EVERY_BUFFER)],
    { cwd: __dirname, stdio: ['ignore', 'pipe', 'inherit'] },
  );
  let length = 0;
  const closed = once(child, 'close');
  // As it is told of the end, not after: Node then empties a stream nobody reads.
  child.once('exit', () => child.stdout.on('data', (chunk: Buffer) => (length += chunk.length)));
  const [code] = (await closed) as [number | null];
  expect(code).toBe(0);
  return length;
}

/** Whether a run's process, its target silent, ended while the read of who the session is was still waited for. */
async function endedBeforeTheRead(mode: 'ended' | 'left'): Promise<boolean> {
  const run = spawnRunner({ scriptPath: () => SILENT_TARGET });
  const ran = await run('sandforge-sync', [mode], new AbortController().signal);
  expect(ran.code).toBe(0);
  expect(ran.stdout).toMatch(/^(true|false)$/);
  return ran.stdout === 'true';
}

describe('a run whose target does not say who the session is', () => {
  it(
    'ends as its main returns',
    async () => {
      expect(await endedBeforeTheRead('ended')).toBe(true);
    },
    STARTS_WITHIN,
  );

  it(
    'would stay for the read otherwise',
    async () => {
      // Positive control: what ending the process is there for. The read is
      // waited for by nothing in the run, and held the process all the same.
      expect(await endedBeforeTheRead('left')).toBe(false);
    },
    STARTS_WITHIN,
  );

  it('ends so on every script that leaves that read behind it', () => {
    const scripts = readdirSync(__dirname)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .filter((name) => readFileSync(join(__dirname, name), 'utf8').includes('keepRunUser('));
    expect(scripts.sort()).toEqual([
      'sandforge-autopilot.ts',
      'sandforge-seed.ts',
      'sandforge-sync.ts',
    ]);
    for (const name of scripts) {
      const source = readFileSync(join(__dirname, name), 'utf8');
      expect(source, name).toMatch(
        /\n {2}main\(\)\n {4}\.then\(\(\) => process\.exit\(process\.exitCode \?\? 0\)\)/,
      );
    }
  });
});

describe('a run that left a call no one answered', () => {
  /** Three answers of it: 6 MB in all. */
  const SIZE_OF_ONE = 2_000_000;

  /** The run, its stdout for `read` to take, and how it ended: its code, its signal, its stderr. */
  async function ended(read: (stdout: Readable) => Promise<void>): Promise<{
    end: [number | null, NodeJS.Signals | null];
    stderr: string;
  }> {
    const child = spawn(
      process.execPath,
      [...process.execArgv, PROBE, 'call-left', String(SIZE_OF_ONE)],
      { cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    // Held by what it left behind, it would stay for half an hour.
    const late = setTimeout(() => child.kill('SIGKILL'), STARTS_WITHIN / 2);
    const closed = once(child, 'close');
    await read(child.stdout);
    const end = (await closed) as [number | null, NodeJS.Signals | null];
    clearTimeout(late);
    return { end, stderr };
  }

  it(
    'gives a reader that takes its time all of it, then ends',
    async () => {
      const chunks: Buffer[] = [];
      const { end, stderr } = await ended(async (stdout) => {
        for await (const chunk of stdout) {
          chunks.push(chunk as Buffer);
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      });
      expect({ end, stderr }).toEqual({ end: [0, null], stderr: 'went to its end\n' });
      const lines = Buffer.concat(chunks).toString().trimEnd().split('\n');
      expect(lines.map((line) => (JSON.parse(line) as { step: number }).step)).toEqual([1, 2, 3]);
      expect(lines.join('').length).toBeGreaterThan(3 * SIZE_OF_ONE);
    },
    STARTS_WITHIN,
  );

  it(
    'goes to its end for a reader that leaves before it, what it writes in an org being no one else’s to finish',
    async () => {
      const { end, stderr } = await ended(async (stdout) => {
        await once(stdout, 'data');
        stdout.destroy();
      });
      expect({ end, stderr }).toEqual({ end: [0, null], stderr: 'went to its end\n' });
    },
    STARTS_WITHIN,
  );
});

describe('a script’s output read through a pipe', () => {
  it(
    'reaches the reader whole although the script ends at once with process.exit()',
    async () => {
      expect((await readThroughPipe()).length).toBe(SIZE);
    },
    STARTS_WITHIN,
  );

  it.skipIf(process.platform === 'win32')(
    'is cut where the pipe stopped taking it without it, on POSIX, where a pipe is written asynchronously',
    async () => {
      // Positive control: what holdOutputWhole is there for. A Windows pipe
      // is written synchronously, and loses nothing either way.
      const left = await leftInThePipe();
      expect(left).toBeGreaterThan(0);
      expect(left).toBeLessThan(PAST_EVERY_BUFFER);
    },
    STARTS_WITHIN,
  );

  it('is held whole by every script, before its main runs, and each ends as its main returns', () => {
    const scripts = readdirSync(__dirname).filter(
      (name) => /^sandforge-[a-z]+\.ts$/.test(name) && !name.endsWith('.test.ts'),
    );
    expect(scripts.length).toBeGreaterThanOrEqual(13);
    for (const name of scripts) {
      const source = readFileSync(join(__dirname, name), 'utf8');
      expect(source, name).toMatch(/\n {2}holdOutputWhole\(\);\n {2}main\(\)/);
      // Its code is 0 or not: a call no one answered holds the process either
      // way. The server makes none, and ends once its last answers are out.
      if (name === 'sandforge-mcp.ts') continue;
      expect(source, name).toMatch(
        /\n {2}main\(\)\n {4}\.then\(\(\) => process\.exit\((?:process\.exitCode \?\? 0)?\)\)/,
      );
    }
  });
});
