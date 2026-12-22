import type { execFile, execFileSync } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { stopProcessTree, stopProcessTreeNow, taskkillPath } from './stopProcessTree.js';

describe('stopProcessTree', () => {
  it("runs the system's own taskkill, never one of the folder the command runs in", () => {
    const run = vi.fn();

    stopProcessTree(4242, run as unknown as typeof execFile);

    expect(run).toHaveBeenCalledWith(
      taskkillPath(),
      ['/pid', '4242', '/T', '/F'],
      { windowsHide: true },
      expect.any(Function),
    );
  });

  it('says when the processes are stopped, a taskkill that found none included', () => {
    const run = vi.fn();
    const stopped = vi.fn();

    stopProcessTree(4242, run as unknown as typeof execFile, stopped);
    expect(stopped).not.toHaveBeenCalled();
    (run.mock.calls[0]?.[3] as (err: Error) => void)(new Error('not found'));

    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it('stops them before it returns, for a process that is ending, and ends well when there are none', () => {
    const run = vi.fn(() => {
      throw new Error('not found');
    });

    stopProcessTreeNow(4242, run as unknown as typeof execFileSync);

    expect(run).toHaveBeenCalledWith(
      taskkillPath(),
      ['/pid', '4242', '/T', '/F'],
      expect.objectContaining({ windowsHide: true, timeout: 5_000 }),
    );
  });

  it('finds it where Windows is installed', () => {
    expect(taskkillPath({ SystemRoot: 'D:\\WinNT' })).toBe('D:\\WinNT\\System32\\taskkill.exe');
    expect(taskkillPath({})).toBe('C:\\Windows\\System32\\taskkill.exe');
  });
});
