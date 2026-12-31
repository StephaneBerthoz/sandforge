import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { paced } from '../src/test/runnerPace.js';
import { endOnceToldTo, mayNeverEnd, type EndingProcess } from './collectAtExit.js';

const PROBE = join(__dirname, 'testing', 'compilesAtExit.ts');

/** A process of the test's, on Node `version`, and what tells it to exit. */
function processOn(version: string): EndingProcess & { exit: () => void } {
  const events = new EventEmitter();
  return {
    version,
    on: (event, listener) => events.on(event, listener),
    off: (event, listener) => events.off(event, listener),
    exit: () => void events.emit('exit'),
  };
}

describe('the collection a command makes as it exits', () => {
  it.each([
    ['v20.19.0', true],
    ['v22.24.0', true],
    ['v24.24.0', true],
    ['v26.14.9', true],
    ['v26.15.0', true],
    ['v26.15.1', false],
    ['v26.16.0', false],
    ['v27.0.0', false],
    ['v27.0.0-nightly20261121', false],
  ])('is made on Node %s: %s', (version, made) => {
    expect(mayNeverEnd(version)).toBe(made);
    const collected: string[] = [];
    const host = processOn(version);
    endOnceToldTo(host, () => void collected.push('collected'));
    host.exit();
    expect(collected).toEqual(made ? ['collected'] : []);
  });

  it('is made once, after the answer, where it is asked for twice', () => {
    const heard: string[] = [];
    const host = processOn('v24.24.0');
    const collect = (): void => void heard.push('collected');
    endOnceToldTo(host, collect);
    host.on('exit', () => void heard.push('answered'));
    // The dispatcher asks, then the script it loads does.
    endOnceToldTo(host, collect);
    host.exit();
    expect(heard).toEqual(['answered', 'collected']);
  });
});

describe('a process told to exit while V8 compiles and its heap is at its limit', () => {
  /** How long the process has to end, its answer written: it takes one second, the exit's own wait. */
  const ENDS_WITHIN = paced(40_000);
  /** The limits, in MB, around what the script holds as it exits: without the collection, it stays under those in the middle. */
  const LIMITS = [22, 24, 26, 28, 30];

  /** How the script ended under a heap limited to `megabytes`, and what it said. */
  const endOf = (megabytes: number): Promise<{ code: number | null; said: string }> =>
    new Promise((ended, failed) => {
      const child = spawn(
        process.execPath,
        [
          '--no-incremental-marking',
          `--initial-old-space-size=${megabytes}`,
          ...['--import', 'tsx', PROBE, 'ended'],
        ],
        { cwd: __dirname, stdio: ['ignore', 'pipe', 'inherit'] },
      );
      let said = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => (said += chunk));
      const killing = setTimeout(() => child.kill('SIGKILL'), ENDS_WITHIN);
      child.once('error', failed);
      child.once('close', (code) => {
        clearTimeout(killing);
        ended({ code, said });
      });
    });

  it(
    'ends under its own code, its answer written',
    async () => {
      const ends = await Promise.all(LIMITS.map(endOf));
      expect(ends).toEqual(LIMITS.map(() => ({ code: 3, said: 'answered number 100000\n' })));
    },
    ENDS_WITHIN + paced(20_000),
  );
});
