/**
 * `--sas-dir` and `--dataset`: the folders of this machine a configuration's
 * file leaves out, given on the line the Frozen panel copies when its own are
 * not the defaults. Each wins over the configuration's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { parseArgs, runFrozen } from './sandforge-frozen.js';

function argv(...args: string[]): string[] {
  return ['node', 'sandforge-frozen.ts', ...args];
}

const made: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sandforge-frozen-places-'));
  made.push(dir);
  return dir;
}

/** Run a parse that is meant to be refused, and report the exit. */
function refuse(...args: string[]): { code: number | undefined; message: string } {
  let code: number | undefined;
  let message = '';
  vi.spyOn(process, 'exit').mockImplementation(((c?: number) => {
    code = c;
    throw new Error('exit');
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
    message += chunk;
    return true;
  }) as never);
  try {
    parseArgs(argv(...args));
  } catch {
    // `process.exit` is stubbed to throw so the parse stops where it would.
  }
  return { code, message };
}

describe('sandforge frozen --sas-dir and --dataset', () => {
  it('reads each folder from the root of the disk', () => {
    expect(
      parseArgs(
        argv(
          'load',
          '--config',
          'f.json',
          '--target',
          'DEV',
          '--sas-dir',
          'sas',
          '--dataset',
          'ds',
        ),
      ),
    ).toMatchObject({ sasDir: resolve('sas'), datasetDir: resolve('ds') });
    expect(parseArgs(argv('load', '--config', 'f.json', '--target', 'DEV'))).not.toHaveProperty(
      'sasDir',
    );
  });

  it('refuses either without its folder', () => {
    expect(refuse('load', '--config', 'f.json', '--target', 'DEV', '--sas-dir')).toEqual({
      code: 2,
      message: '--sas-dir wants a value. Nothing was run. Run with --help.\n',
    });
    expect(refuse('load', '--config', 'f.json', '--target', 'DEV', '--dataset').code).toBe(2);
  });

  it('keeps the run in the sas the line names, over the one the configuration gives', async () => {
    const dir = tempDir();
    const given = join(dir, 'given-sas');
    const named = join(dir, 'named-sas');
    const config = join(dir, 'case.sandforge-frozen.json');
    writeFileSync(
      config,
      JSON.stringify({ rootObject: 'Case', axes: [], edgeCases: [], sasDir: given }),
    );
    vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation((() => true) as never);

    await runFrozen(
      parseArgs(
        argv('status', '--config', config, '--sas-dir', named, '--dataset', join(dir, 'ds')),
      ),
    );

    expect(existsSync(join(named, 'cli-store.json'))).toBe(true);
    expect(existsSync(given)).toBe(false);
    // The configuration the handler kept, as the run read it.
    const store = JSON.parse(readFileSync(join(named, 'cli-store.json'), 'utf8')) as Record<
      string,
      { value: string }
    >;
    expect(JSON.parse(store['frozen:config']?.value ?? '{}')).toMatchObject({
      sasDir: named,
      datasetDir: join(dir, 'ds'),
    });
  });
});
