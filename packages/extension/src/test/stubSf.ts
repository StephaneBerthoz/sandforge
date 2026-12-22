/**
 * An `sf` on disk, for the tests that start one for real: what Node, a shell
 * or `cmd.exe` do between SandForge and the CLI is what those tests are about.
 *
 * Lives under `src/test/` with no `.test.ts` suffix: a helper, not a suite.
 */

import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/** An `sf` written to a folder, and what it was started with. */
export interface StubSf {
  /** A PATH that finds it before any other `sf`, and node after it. */
  path: string;
  /** The words of each start, in order. */
  starts: () => string[];
}

/**
 * Write an `sf` to `folder` that runs `body`, the code of a Node script with,
 * at hand, `args` (its words), `line` (them joined), `piped` (whether its
 * output goes to a pipe, not to a file) and `print(value)`, which writes a
 * value to its output as JSON.
 */
export function stubSf(folder: string, body: string): StubSf {
  mkdirSync(folder, { recursive: true });
  const log = join(folder, 'starts.log');
  writeFileSync(
    join(folder, 'stub-sf.cjs'),
    [
      `const { appendFileSync, fstatSync, writeSync } = require('node:fs');`,
      `const args = process.argv.slice(2);`,
      `const line = args.join(' ');`,
      `const piped = !fstatSync(1).isFile();`,
      `const print = (value) => void writeSync(1, JSON.stringify(value));`,
      `appendFileSync(${JSON.stringify(log)}, line + '\\n');`,
      body,
    ].join('\n'),
  );
  writeFileSync(
    join(folder, 'sf'),
    `#!/bin/sh\nexec "${process.execPath}" "${join(folder, 'stub-sf.cjs')}" "$@"\n`,
  );
  chmodSync(join(folder, 'sf'), 0o755);
  writeFileSync(join(folder, 'sf.cmd'), `@"${process.execPath}" "%~dp0stub-sf.cjs" %*\r\n`);
  return {
    path: [folder, process.env.PATH ?? ''].join(delimiter),
    starts: () =>
      existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [],
  };
}
