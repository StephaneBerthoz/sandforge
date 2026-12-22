import { existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { readOutputFiles } from './sfOutputFiles';
import type { OutputFilePaths } from './sfOutputFiles';

describe('readOutputFiles', () => {
  it('hands the run two files of a new folder in the temp folder, reads them, then removes the folder', async () => {
    let given: OutputFilePaths | undefined;

    const files = await readOutputFiles(async (paths) => {
      given = paths;
      expect(existsSync(dirname(paths.stdout))).toBe(true);
      writeFileSync(paths.stdout, '{"status":0}');
      writeFileSync(paths.stderr, 'Warning: one');
    });

    expect(files).toEqual({ stdout: '{"status":0}', stderr: 'Warning: one' });
    expect(given).toBeDefined();
    const folder = dirname(given?.stdout ?? '');
    expect(dirname(given?.stderr ?? '')).toBe(folder);
    expect(dirname(folder)).toBe(tmpdir());
    expect(basename(folder)).toMatch(/^sandforge-sf-/);
    expect(existsSync(folder)).toBe(false);
  });

  it('gives each run a folder of its own', async () => {
    const folders: string[] = [];
    const record = async (paths: OutputFilePaths): Promise<void> => {
      folders.push(dirname(paths.stdout));
    };

    await readOutputFiles(record);
    await readOutputFiles(record);

    expect(new Set(folders).size).toBe(2);
  });

  it('returns what the run wrote and how it failed, and removes the folder all the same', async () => {
    let folder = '';
    const refusal = new Error('Command failed: sf org list --json');

    const files = await readOutputFiles(async (paths) => {
      folder = dirname(paths.stdout);
      writeFileSync(paths.stdout, '{"status":1}');
      throw refusal;
    });

    expect(files).toEqual({ stdout: '{"status":1}', stderr: '', failure: refusal });
    expect(existsSync(folder)).toBe(false);
  });

  it('listens to the end of the process while a run writes there, and no longer', async () => {
    const heard = (): number[] =>
      ['exit', 'SIGINT', 'SIGTERM', 'SIGHUP'].map((event) => process.listenerCount(event));
    const before = heard();
    let end = (): void => undefined;
    const waits = (): Promise<void> => new Promise((resolve) => (end = resolve));

    const first = readOutputFiles(waits);
    // Two at once are heard for by one listener.
    await readOutputFiles(async () => undefined);
    expect(heard()).toEqual(before.map((count) => count + 1));
    end();
    await first;

    expect(heard()).toEqual(before);
  });

  it('removes its folder on a signal it cannot send itself again, as Windows a SIGHUP, and leaves the end to the system', async () => {
    // Heard alone, as by a process that has no listener of its own on it.
    const others = process.listeners('SIGHUP');
    for (const listener of others) process.off('SIGHUP', listener);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('kill ENOSYS'), { code: 'ENOSYS' });
    });
    let removed: boolean | undefined;
    try {
      const files = await readOutputFiles(async (paths) => {
        process.emit('SIGHUP', 'SIGHUP');
        removed = !existsSync(dirname(paths.stdout));
      });

      expect(files).toEqual({ stdout: '', stderr: '' });
      expect(removed).toBe(true);
      expect(kill).toHaveBeenCalledWith(process.pid, 'SIGHUP');
    } finally {
      kill.mockRestore();
      for (const listener of others) process.on('SIGHUP', listener);
    }
  });

  it('reads a file the run never wrote as nothing', async () => {
    const files = await readOutputFiles(async () => undefined);

    expect(files).toEqual({ stdout: '', stderr: '' });
  });
});
