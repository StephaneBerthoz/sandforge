import type { execFile } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import { stopProcessTree, taskkillPath } from './stopProcessTree.js';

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

  it('finds it where Windows is installed', () => {
    expect(taskkillPath({ SystemRoot: 'D:\\WinNT' })).toBe('D:\\WinNT\\System32\\taskkill.exe');
    expect(taskkillPath({})).toBe('C:\\Windows\\System32\\taskkill.exe');
  });
});
