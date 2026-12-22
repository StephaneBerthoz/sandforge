import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('child_process', () => ({ exec: vi.fn(), execFile: vi.fn() }));

import { exec, execFile } from 'child_process';
import { readThroughFiles } from './sfRun.js';

/**
 * A run sent to files on Windows, stopped at its limit: the shell is all
 * `exec` stops there, and sf's own process under it holds the files open. The
 * platform and the processes are stood in for, so this runs on every host;
 * `sfRun.test.ts` starts a real `sf.cmd` on Windows.
 */
describe('a run of sf sent to files, on Windows', () => {
  const realPlatform = process.platform;
  let temp: string;
  /** What `taskkill` calls once it has stopped the processes. */
  let killed: Array<() => void>;

  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), 'sandforge-windows-'));
    mkdirSync(join(temp, 'made'));
    for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, join(temp, 'made'));
    Object.defineProperty(process, 'platform', { value: 'win32' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    killed = [];
    vi.mocked(execFile).mockImplementation(((...args: unknown[]) => {
      killed.push(args.at(-1) as () => void);
    }) as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(process, 'platform', { value: realPlatform });
    vi.unstubAllEnvs();
    vi.mocked(execFile).mockReset();
    rmSync(temp, { recursive: true, force: true });
  });

  /** A run whose shell, process 4242, ends as `running` settles. */
  function shellThat(running: Promise<unknown>): ReturnType<typeof vi.fn> {
    const started = vi.fn(() => Object.assign(running, { child: { pid: 4242 } }));
    Object.assign(exec, { [promisify.custom]: started });
    return started;
  }

  it('stops the shell and all it started, and removes its files once they are stopped', async () => {
    let shellEnds = (_err: Error): void => undefined;
    const started = shellThat(new Promise((_resolve, reject) => (shellEnds = reject)));

    const run = readThroughFiles('sf org display', 30_000);
    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    // Left to exec, the limit would stop the shell alone, and taskkill find nothing by it.
    expect(started.mock.calls[0]?.[1]).not.toHaveProperty('timeout');
    await vi.advanceTimersByTimeAsync(30_000);

    expect(vi.mocked(execFile).mock.calls.map((call) => call[1])).toEqual([
      ['/pid', '4242', '/T', '/F'],
    ]);
    shellEnds(Object.assign(new Error('Command failed'), { code: 1 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(readdirSync(join(temp, 'made'))).toHaveLength(1);
    killed[0]?.();

    await expect(run).resolves.toMatchObject({
      ran: true,
      killed: true,
      failure: 'its 30 s limit',
    });
    expect(readdirSync(join(temp, 'made'))).toEqual([]);
  });

  it('waits for no taskkill that hangs', async () => {
    const started = shellThat(new Promise(() => undefined));

    const run = readThroughFiles('sf org display', 30_000);
    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(32_000);

    await expect(run).resolves.toMatchObject({ killed: true });
  });
});
