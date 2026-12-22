import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SfdxBridge } from './SfdxBridge';
import { sfChildEnv } from './sfEnvironment';
import { withInstalledSf } from './sfInstallFolder';

const INSTALLED = 'C:\\Program Files\\sf\\bin\\sf.cmd';
/** A machine where the installer has just put `sf` in its folder. */
const justInstalled = (path: string): boolean => path === INSTALLED;

describe('withInstalledSf', () => {
  it("adds the installer's folder last, under the name PATH has, when it holds an sf", () => {
    const env = withInstalledSf(
      { ProgramFiles: 'C:\\Program Files', Path: 'C:\\Windows\\system32;D:\\my-sf\\bin' },
      'win32',
      justInstalled,
    );

    // An sf the user chose is found first, and no second PATH hides the first.
    expect(env).toEqual({
      ProgramFiles: 'C:\\Program Files',
      Path: 'C:\\Windows\\system32;D:\\my-sf\\bin;C:\\Program Files\\sf\\bin',
    });
  });

  it.each([
    'C:\\Program Files\\sf\\bin',
    'c:\\program files\\SF\\bin\\',
    '"C:\\Program Files\\sf\\bin"',
  ])('adds nothing when PATH names the folder already, written %s', (written) => {
    const host = { ProgramFiles: 'C:\\Program Files', PATH: `${written};C:\\Windows` };

    expect(withInstalledSf(host, 'win32', justInstalled)).toEqual(host);
  });

  it('adds nothing when the folder holds no sf', () => {
    const host = { ProgramFiles: 'C:\\Program Files', Path: 'C:\\Windows' };

    expect(withInstalledSf(host, 'win32', () => false)).toEqual(host);
  });

  it('reads the 64-bit Program Files a 32-bit process is not given as its own', () => {
    const env = withInstalledSf(
      {
        ProgramFiles: 'C:\\Program Files (x86)',
        ProgramW6432: 'C:\\Program Files',
        Path: 'C:\\Windows;',
      },
      'win32',
      justInstalled,
    );

    expect(env.Path).toBe('C:\\Windows;C:\\Program Files\\sf\\bin');
  });

  it('looks nowhere on macOS and Linux', () => {
    const isThere = vi.fn(() => true);
    const host = { ProgramFiles: '/opt', PATH: '/usr/bin' };

    expect(withInstalledSf(host, 'linux', isThere)).toBe(host);
    expect(withInstalledSf(host, 'darwin', isThere)).toBe(host);
    expect(isThere).not.toHaveBeenCalled();
  });
});

// The whole way, on Windows: a real cmd.exe, a PATH without the CLI, and an
// sf.cmd where the installer puts it.
describe.skipIf(process.platform !== 'win32')('an sf installed while VS Code was open', () => {
  let programFiles: string;

  beforeEach(() => {
    programFiles = mkdtempSync(join(tmpdir(), 'program files '));
    mkdirSync(join(programFiles, 'sf', 'bin'), { recursive: true });
    writeFileSync(
      join(programFiles, 'sf', 'bin', 'sf.cmd'),
      '@echo @salesforce/cli/2.160.0 win32-x64 node-v24.0.0\r\n',
    );
    vi.stubEnv('ProgramW6432', programFiles);
    vi.stubEnv('PATH', join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(programFiles, { recursive: true, force: true });
  });

  it('is found without the PATH the window started with naming it', async () => {
    expect(Object.values(sfChildEnv()).join('\n')).toContain(join(programFiles, 'sf', 'bin'));
    const bridge = new SfdxBridge();

    expect(await bridge.isCliAvailable()).toBe(true);
    expect(bridge.cliVersionLine()).toBe('@salesforce/cli/2.160.0 win32-x64 node-v24.0.0');
  });
});
