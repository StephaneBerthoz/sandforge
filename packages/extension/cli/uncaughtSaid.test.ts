import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { paced } from '../src/test/runnerPace.js';
import { sayUncaught, type CatchingProcess } from './uncaughtSaid.js';

const PROBE = join(__dirname, 'testing', 'throwsUncaught.ts');
const STARTS_WITHIN = paced(60_000);

/** A process of the test's: what it says, and the code it ends on. */
function processOf(): { host: CatchingProcess; raise: (err: unknown) => void; said: string[] } {
  const events = new EventEmitter();
  const said: string[] = [];
  return {
    host: {
      stderr: { write: (text) => said.push(text) },
      on: (event, listener) => events.on(event, listener),
      exit: (code) => said.push(`exit ${code}`),
    },
    raise: (err) => void events.emit('uncaughtException', err),
    said,
  };
}

/** How the probe ended, told how to throw. */
function ran(how: 'listener' | 'promise', ...more: string[]): Promise<Record<string, unknown>> {
  return new Promise((done, failed) => {
    const child = spawn(process.execPath, ['--import', 'tsx', PROBE, how, ...more], {
      cwd: join(__dirname, '..'),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.once('error', failed);
    child.once('close', (code) => done({ code, stdout, stderr }));
  });
}

describe('an error nothing of a command caught', () => {
  it('ends it on the error’s words, on one line and once, asked for twice', () => {
    const { host, raise, said } = processOf();
    sayUncaught(host);
    sayUncaught(host);
    raise(new Error('The org\n::error::hung up.'));
    expect(said).toEqual(['The org ::error::hung up.\n', 'exit 1']);
  });

  it.each(['listener', 'promise'] as const)(
    'says no frame of its stack, thrown by a %s, and answers --json',
    async (how) => {
      const words = 'The connection to org.example.invalid was cut as it wrote.';
      expect(await ran(how)).toEqual({ code: 1, stdout: '', stderr: `${words}\n` });
      const asked = await ran(how, '--json');
      expect(asked).toMatchObject({ code: 1, stderr: `${words}\n` });
      expect(JSON.parse(String(asked['stdout']))).toMatchObject({
        refused: { code: 'FAILED', message: words },
      });
    },
    STARTS_WITHIN,
  );
});
