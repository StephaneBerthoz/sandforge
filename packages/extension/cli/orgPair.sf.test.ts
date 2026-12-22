import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSfReading } from '../src/core/connection/sfRun.js';
import { stubSf } from '../src/test/stubSf.js';
import { loadOrgPair } from './orgPair.js';

/** The two orgs of a run loaded through an `sf` that is a process of its own and prints nothing to a pipe. */

describe('the two orgs of a run, loaded through files', () => {
  let folder: string;
  let temp: string;

  beforeEach(() => {
    resetSfReading();
    folder = mkdtempSync(join(tmpdir(), 'sandforge-pair-'));
    temp = join(folder, 'temp');
    mkdirSync(temp);
    for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, temp);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });

  it("leave no token on disk as the source's refusal is given, though the target's was being read", async () => {
    // The source's session is refused while sf, which has written the
    // target's token to its file, has not ended yet.
    const stub = stubSf(
      join(folder, 'bin'),
      `
      const alias = args[args.indexOf('--target-org') + 1] || args[args.indexOf('-o') + 1];
      if (piped) process.exit(0);
      if (line.startsWith('org display')) {
        print({ status: 0, result: { id: '00D000000000001AAA', username: 'user@example.com',
          instanceUrl: 'https://example.my.salesforce.com' } });
      } else if (line.includes('SRC')) {
        print({ status: 1, name: 'RefreshTokenAuthError', message: 'expired access/refresh token' });
        process.exitCode = 1;
      } else {
        print({ status: 0, result: { accessToken: 'live-target-token' } });
        setTimeout(() => undefined, 3_000);
      }
    `,
    );
    vi.stubEnv('PATH', stub.path);

    await expect(loadOrgPair('SRC', 'DEV')).rejects.toThrow();

    expect(stub.starts()).toContain('org auth show-access-token -o DEV --json');
    expect(readdirSync(temp)).toEqual([]);
  });
});
