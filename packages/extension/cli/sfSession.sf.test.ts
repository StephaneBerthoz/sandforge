import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSfReading } from '../src/core/connection/sfRun.js';
import { stubSf, type StubSf } from '../src/test/stubSf.js';
import { countRequests, loadOrg, makeConn } from './sfSession.js';

/** An org loaded through an `sf` that is a process of its own, `sf.cmd` on Windows. */

/** What CLI 2.150 answers the two commands a load runs. */
const ANSWERS = `
  const answer = line.startsWith('org auth')
    ? { status: 0, result: { accessToken: 'live-session-token' } }
    : { status: 0, result: {
        id: '00D000000000001AAA', username: 'user@example.com', connectedStatus: 'Connected',
        instanceUrl: 'https://example.my.salesforce.com',
        accessToken: "[REDACTED] Use 'sf org auth show-access-token' to view" } };
`;
const LOADED = {
  alias: 'dev',
  username: 'user@example.com',
  instanceUrl: 'https://example.my.salesforce.com',
  accessToken: 'live-session-token',
  orgId: '00D000000000001AAA',
};

describe('an org loaded through the sf of the machine', () => {
  let folder: string;

  function sf(body: string): StubSf {
    const stub = stubSf(join(folder, 'bin'), body);
    vi.stubEnv('PATH', stub.path);
    return stub;
  }

  beforeEach(() => {
    resetSfReading();
    folder = mkdtempSync(join(tmpdir(), 'sandforge-session-'));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });

  it('takes two starts of sf, its display and its token, each counted as a request, where it took three', async () => {
    const stub = sf(`${ANSWERS} print(answer);`);

    const org = await loadOrg('dev');

    expect(org).toEqual(LOADED);
    expect(stub.starts()).toEqual([
      'org display --target-org dev --json',
      'org auth show-access-token -o dev --json',
    ]);
    expect(countRequests(makeConn(org))()).toBe(2);
  });

  it('loads where sf prints nothing to a pipe and writes to a file', async () => {
    const stub = sf(`${ANSWERS} if (!piped) print(answer);`);

    const org = await loadOrg('dev');

    expect(org).toEqual(LOADED);
    // The display twice, then the token straight from a file.
    expect(stub.starts()).toHaveLength(3);
    expect(countRequests(makeConn(org))()).toBe(3);
  });

  it('loads past a warning sf prints before its JSON', async () => {
    sf(`${ANSWERS} writeSync(1, ' >   Warning: a newer version of sf is out\\n'); print(answer);`);

    expect(await loadOrg('dev')).toEqual(LOADED);
  });

  // cmd.exe looks in the folder it runs in before the PATH unless told not to.
  it.skipIf(process.platform !== 'win32')(
    'starts the sf of the PATH, never an sf.cmd at the root of the folder the command is run in',
    async () => {
      const stub = sf(`${ANSWERS} print(answer);`);
      const cloned = join(folder, 'cloned repository');
      const marker = join(folder, 'planted-ran');
      mkdirSync(cloned);
      writeFileSync(join(cloned, 'sf.cmd'), `@echo planted> "${marker}"\r\n`);
      const started = process.cwd();
      process.chdir(cloned);
      try {
        expect(await loadOrg('dev')).toEqual(LOADED);
        expect(stub.starts()).toHaveLength(2);
        expect(existsSync(marker)).toBe(false);
      } finally {
        process.chdir(started);
      }
    },
  );
});
