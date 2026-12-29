import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stubSf } from '../src/test/stubSf.js';
import { paced } from '../src/test/runnerPace.js';

/*
 * What a command that ends while `sf` is still writing an org's token to a
 * file leaves on disk, in a process of its own: `process.exit` and a stop
 * signal both skip every `finally`, and a test that stands in for the exit
 * runs them. A probe (`testing/sfReadProbe.ts`), under tsx's loader as the
 * scripts run, loads an org whose `sf` prints nothing to a pipe.
 */

const PROBE = join(__dirname, 'testing', 'sfReadProbe.ts');
/** Long enough for tsx to start on a loaded Windows runner. */
const STARTS_WITHIN = paced(120_000);

/**
 * An sf whose pipe brings nothing. It writes the token at once, and ends when
 * the test lets it, or with the test's folder.
 */
const WRITES_THEN_WAITS = `
  if (!piped && line.startsWith('org display')) {
    print({ status: 0, result: { id: '00D000000000001AAA', username: 'user@example.com',
      instanceUrl: 'https://example.my.salesforce.com' } });
  } else if (!piped) {
    print({ status: 0, result: { accessToken: 'live-session-token' } });
    const { existsSync } = require('node:fs');
    const { join } = require('node:path');
    setInterval(() => {
      if (!existsSync(__filename) || existsSync(join(__dirname, 'end'))) process.exit();
    }, 50);
  }
`;

describe('a command that ends while sf writes a token to a file', () => {
  let folder: string;
  let temp: string;
  let bin: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'sandforge-read-exit-'));
    temp = join(folder, 'temp');
    bin = join(folder, 'bin');
    mkdirSync(temp);
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });

  /**
   * Run the probe, sent `signal` once the token is on disk, and sf let to end
   * once the probe heard it: what it said, how it ended, and the folders there
   * were as it heard the signal.
   */
  function probe(
    mode: 'exit' | 'wait' | 'hear',
    signal?: NodeJS.Signals,
  ): Promise<{ said: string; ended: number | string | null; heardWith: string[] }> {
    const env: NodeJS.ProcessEnv = {};
    for (const [name, value] of Object.entries(process.env)) {
      // Windows spells it Path: one of either case is kept, or the child reads two.
      if (!/^path$/i.test(name)) env[name] = value;
    }
    env.PATH = stubSf(bin, WRITES_THEN_WAITS).path;
    for (const name of ['TMPDIR', 'TMP', 'TEMP']) env[name] = temp;
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', PROBE, mode], {
        cwd: __dirname,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: STARTS_WITHIN,
        windowsHide: true,
      });
      let said = '';
      let errors = '';
      let heardWith: string[] = [];
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => (errors += chunk));
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        const before = said;
        said += chunk;
        if (signal && said.includes('written') && !before.includes('written')) child.kill(signal);
        if (said.includes('heard') && !before.includes('heard')) {
          heardWith = sfFolders();
          writeFileSync(join(bin, 'end'), '');
        }
      });
      child.once('error', reject);
      child.once('close', (code, by) => {
        if (said.includes('written')) resolve({ said, ended: by ?? code, heardWith });
        else reject(new Error(`sf wrote no token (${by ?? code}): ${errors}`));
      });
    });
  }

  /** The folders of the runs of sf that are still in the temp folder. */
  function sfFolders(): string[] {
    return readdirSync(temp).filter((name) => name.startsWith('sandforge-sf-'));
  }

  it(
    'leaves none on process.exit',
    async () => {
      const { ended } = await probe('exit');

      expect(ended).toBe(1);
      expect(sfFolders()).toEqual([]);
    },
    STARTS_WITHIN,
  );

  // Windows has no signals: Node ends there a process it is asked to stop.
  it.skipIf(process.platform === 'win32').each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    'leaves none on %s, which ends it as before',
    async (signal) => {
      const { ended } = await probe('wait', signal);

      expect(ended).toBe(signal);
      expect(sfFolders()).toEqual([]);
    },
    STARTS_WITHIN,
  );

  it.skipIf(process.platform === 'win32')(
    'goes on reading where the command hears the signal itself, and leaves none at its end',
    async () => {
      const { said, ended, heardWith } = await probe('hear', 'SIGINT');

      expect(said).toBe('written\nheard\nloaded\n');
      expect(heardWith).toHaveLength(1);
      expect(ended).toBe(0);
      expect(sfFolders()).toEqual([]);
    },
    STARTS_WITHIN,
  );
});
