/**
 * `--sas-dir` and `--dataset`: the folders of this machine a configuration's
 * file leaves out, given on the line the Frozen panel copies when its own are
 * not the defaults. Each wins over the configuration's.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { findRepoRoot } from '../src/modules/frozendataset/SasPathGuard.js';
import { messageLines, parseArgs, runFrozen } from './sandforge-frozen.js';

function argv(...args: string[]): string[] {
  return ['node', 'sandforge-frozen.ts', ...args];
}

/*
 * The home folder a test gives. HOME alone does not reach `homedir()` in a
 * worker thread, where the mutation run plays these tests: the environment is a
 * copy there, and the default sas went into the real home folder.
 */
const given = vi.hoisted(() => ({ home: undefined as string | undefined }));
vi.mock('node:os', async (importOriginal) => {
  const os = await importOriginal<typeof import('node:os')>();
  const homedir = (): string => given.home ?? os.homedir();
  return { ...os, homedir, default: { ...os, homedir } };
});

const made: string[] = [];
afterEach(() => {
  given.home = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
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

  it('refuses a sas inside the repository before it makes it, nothing made there', async () => {
    // Made first, the sas and the store kept in it were written into the
    // repository before the handler's guard refused them.
    const dir = tempDir();
    const inside = join(findRepoRoot(process.cwd()), `.places-sas-${process.pid}`);
    made.push(inside);
    const config = join(dir, 'case.sandforge-frozen.json');
    writeFileSync(config, JSON.stringify({ rootObject: 'Case', axes: [], edgeCases: [] }));
    let stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);

    await expect(
      runFrozen(parseArgs(argv('status', '--config', config, '--sas-dir', inside))),
    ).rejects.toThrow('exit 1');

    expect(existsSync(inside)).toBe(false);
    expect(stderr).toMatch(
      /^refused \(SAS_PATH_REFUSED\): Refusing output path inside the repository: /,
    );
    expect(stderr).toContain('Nothing was created there');
  });

  it('runs a step from a folder no repository holds, where the sas guard threw and ended it on 1', async () => {
    const dir = tempDir();
    const sas = join(dir, 'sas');
    const config = join(dir, 'case.sandforge-frozen.json');
    writeFileSync(config, JSON.stringify({ rootObject: 'Case', axes: [], edgeCases: [] }));
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    let stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}`);
    }) as never);

    await runFrozen(parseArgs(argv('status', '--config', config, '--sas-dir', sas)));

    expect(stderr).not.toContain('No repository root found');
    expect(stderr).not.toContain('SAS_PATH_REFUSED');
    expect(process.exitCode ?? 0).toBe(0);
    expect(existsSync(join(sas, 'cli-store.json'))).toBe(true);
  });

  it('uses the default sas from a home folder kept in git, where it refused its own default', async () => {
    const home = tempDir();
    mkdirSync(join(home, '.git'));
    given.home = home;
    vi.spyOn(process, 'cwd').mockReturnValue(home);
    const config = join(home, 'case.sandforge-frozen.json');
    writeFileSync(config, JSON.stringify({ rootObject: 'Case', axes: [], edgeCases: [] }));
    let stderr = '';
    vi.spyOn(process.stdout, 'write').mockImplementation((() => true) as never);
    vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string) => {
      stderr += chunk;
      return true;
    }) as never);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`exit ${code}: ${stderr}`);
    }) as never);

    await runFrozen(parseArgs(argv('status', '--config', config)));

    expect(existsSync(join(home, '.sandforge-sas', 'cli-store.json'))).toBe(true);
  });

  it('prints the warning that git may commit the sas with the home folder, and no other notification', () => {
    const notification = (code: string) => ({
      type: 'notification',
      payload: { level: 'warning', title: 'Frozen', message: 'Your home folder…', code },
    });

    expect(messageLines(notification('FROZEN_SAS_IN_HOME_REPOSITORY'))).toEqual([
      'warning: Your home folder…',
    ]);
    expect(messageLines(notification('FROZEN_SALT_CREATED'))).toEqual([]);
  });
});
