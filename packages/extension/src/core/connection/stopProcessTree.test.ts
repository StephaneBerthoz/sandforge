import type { execFile, execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { ANOTHER_PID } from '../../test/otherProcesses.js';
import {
  processTreeStopped,
  stopProcessTree,
  stopProcessTreeNow,
  taskkillPath,
} from './stopProcessTree.js';

describe('stopProcessTree', () => {
  it("runs the system's own taskkill, never one of the folder the command runs in", () => {
    const run = vi.fn();

    stopProcessTree(ANOTHER_PID, run as unknown as typeof execFile);

    expect(run).toHaveBeenCalledWith(
      taskkillPath(),
      ['/pid', String(ANOTHER_PID), '/T', '/F'],
      { windowsHide: true },
      expect.any(Function),
    );
  });

  it('says when the processes are stopped, a taskkill that found none included', () => {
    const run = vi.fn();
    const stopped = vi.fn();

    stopProcessTree(ANOTHER_PID, run as unknown as typeof execFile, stopped);
    expect(stopped).not.toHaveBeenCalled();
    (run.mock.calls[0]?.[3] as (err: Error) => void)(new Error('not found'));

    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it('is waited for until they are stopped, or two seconds when taskkill hangs', async () => {
    vi.useFakeTimers();
    try {
      const run = vi.fn();
      const quick = vi.fn();
      const hung = vi.fn();

      void processTreeStopped(ANOTHER_PID, run as unknown as typeof execFile).then(quick);
      void processTreeStopped(4343, run as unknown as typeof execFile).then(hung);
      (run.mock.calls[0]?.[3] as () => void)();
      await vi.advanceTimersByTimeAsync(1_999);
      expect(quick).toHaveBeenCalledTimes(1);
      expect(hung).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);

      expect(hung).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops them before it returns, for a process that is ending, and ends well when there are none', () => {
    const run = vi.fn(() => {
      throw new Error('not found');
    });

    stopProcessTreeNow(ANOTHER_PID, run as unknown as typeof execFileSync);

    expect(run).toHaveBeenCalledWith(
      taskkillPath(),
      ['/pid', String(ANOTHER_PID), '/T', '/F'],
      expect.objectContaining({ windowsHide: true, timeout: 5_000 }),
    );
  });

  it('finds it where Windows is installed', () => {
    expect(taskkillPath({ SystemRoot: 'D:\\WinNT' })).toBe('D:\\WinNT\\System32\\taskkill.exe');
    expect(taskkillPath({})).toBe('C:\\Windows\\System32\\taskkill.exe');
  });
});
