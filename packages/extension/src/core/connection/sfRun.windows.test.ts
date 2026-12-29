import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('child_process', () => ({ exec: vi.fn(), execFile: vi.fn() }));

import { exec, execFile } from 'child_process';
import { ANOTHER_PID } from '../../test/otherProcesses.js';
import { askSf, execAsync, readThroughFiles, resetSfReading } from './sfRun.js';

/**
 * A run of sf on Windows, stopped at its limit: the shell is all `exec` stops
 * there, and sf's own process under it goes on, holding its files or its
 * pipes open. The platform and the processes are stood in for, so this runs
 * on every host; `sfRun.test.ts` starts a real `sf.cmd` on Windows.
 */
describe('a run of sf on Windows, past its limit', () => {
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

  /** A run whose shell, another process, ends as `running` settles. */
  function shellThat(running: Promise<unknown>): ReturnType<typeof vi.fn> {
    const started = vi.fn(() => Object.assign(running, { child: { pid: ANOTHER_PID } }));
    Object.assign(exec, { [promisify.custom]: started });
    return started;
  }

  it('sent to files, stops the shell and all it started, and removes its files once they are stopped', async () => {
    let shellEnds = (_err: Error): void => undefined;
    const started = shellThat(new Promise((_resolve, reject) => (shellEnds = reject)));

    const run = readThroughFiles('sf org display', 30_000);
    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    // Left to exec, the limit would stop the shell alone, and taskkill find nothing by it.
    expect(started.mock.calls[0]?.[1]).not.toHaveProperty('timeout');
    await vi.advanceTimersByTimeAsync(30_000);

    expect(vi.mocked(execFile).mock.calls.map((call) => call[1])).toEqual([
      ['/pid', String(ANOTHER_PID), '/T', '/F'],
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

  it('sent to files, waits for no taskkill that hangs', async () => {
    const started = shellThat(new Promise(() => undefined));

    const run = readThroughFiles('sf org display', 30_000);
    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(32_000);

    await expect(run).resolves.toMatchObject({ killed: true });
  });

  describe('read through its pipes', () => {
    /** Ends the shell, another process, as `exec` calls back. */
    let shellEnds: (error: Error | null, stdout: string, stderr: string) => void;

    beforeEach(() => {
      resetSfReading();
      vi.mocked(exec).mockReset();
      vi.mocked(exec).mockImplementation(((...args: unknown[]) => {
        shellEnds = args.at(-1) as typeof shellEnds;
        return { pid: ANOTHER_PID };
      }) as never);
    });

    it('stops the shell and all it started at its limit, while the shell is there to find them by', async () => {
      const asked = askSf(['org', 'display', '--json'], 30_000).catch((err: unknown) => err);
      await vi.waitFor(() => expect(exec).toHaveBeenCalled());
      // Left to exec, the limit would stop the shell alone, and taskkill find nothing by it.
      expect(vi.mocked(exec).mock.calls[0]?.[1]).not.toHaveProperty('timeout');
      await vi.advanceTimersByTimeAsync(29_000);
      expect(execFile).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);

      expect(vi.mocked(execFile).mock.calls.map((call) => call[1])).toEqual([
        ['/pid', String(ANOTHER_PID), '/T', '/F'],
      ]);
      // Stopped, the shell ends on an exit code of its own, which is no answer of sf.
      shellEnds(Object.assign(new Error('Command failed'), { code: 1, killed: false }), '', '');
      killed[0]?.();

      expect(await asked).toMatchObject({ why: 'timeout', timeoutMs: 30_000 });
      expect(exec).toHaveBeenCalledTimes(1);
    });

    it('waits for no taskkill that hangs', async () => {
      const asked = askSf(['org', 'display', '--json'], 30_000).catch((err: unknown) => err);
      await vi.waitFor(() => expect(exec).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(32_000);

      expect(await asked).toMatchObject({ why: 'timeout' });
    });

    it('stops nothing of an sf that answered in time', async () => {
      const asked = askSf(['org', 'display', '--json'], 30_000);
      await vi.waitFor(() => expect(exec).toHaveBeenCalled());
      shellEnds(null, '{"status":0}', '');
      await vi.advanceTimersByTimeAsync(60_000);

      expect(await asked).toMatchObject({ stdout: '{"status":0}', runs: 1 });
      expect(execFile).not.toHaveBeenCalled();
    });
  });

  it('asked its version or its list, stops the shell and all it started, and says it was stopped', async () => {
    const started = shellThat(new Promise(() => undefined));

    const run = execAsync('sf --version', { timeout: 30_000 }).catch((err: unknown) => err);
    await vi.waitFor(() => expect(started).toHaveBeenCalled());
    expect(started.mock.calls[0]?.[1]).not.toHaveProperty('timeout');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(vi.mocked(execFile).mock.calls.map((call) => call[1])).toEqual([
      ['/pid', String(ANOTHER_PID), '/T', '/F'],
    ]);
    killed[0]?.();

    expect(await run).toMatchObject({ killed: true });
  });
});
