/**
 * A script for `collectAtExit.test.ts`, which exits while V8 still compiles
 * its functions and its heap stands near its limit.
 *
 * Run with `--no-incremental-marking` and `--initial-old-space-size=<MB>`, it
 * is what a command is on a busy machine now and then: a thread that compiles
 * asks for a collection once the main thread makes none any more. `<MB>` is
 * the limit it starts under: near what the script holds as it exits, it hangs
 * each time, unless `ended` asks for what every command does.
 */
import { pbkdf2 } from 'node:crypto';
import { endOnceToldTo } from '../collectAtExit.js';

if (process.argv[2] === 'ended') endOnceToldTo();

const held = Array.from({ length: 100_000 }, (_, at) => ({ at }));
const steps = Array.from(
  { length: 150 },
  (_, at) => `s = (s * 31 + a * i + ${at}) | 0; if (s === ${at * 7}) o.p${at} = s;`,
).join('\n');
const functions = Array.from(
  { length: 150 },
  (_, at) =>
    // Functions of their own, each long enough to compile: a loop of one is compiled once.
    new Function(
      'a',
      `let s = ${at}; const o = {}; for (let i = 0; i < 6; i++) { ${steps} } return s;`,
    ) as (a: number) => number,
);

setTimeout(() => {
  // The exit waits for this too: the compiles go on while the main thread waits.
  pbkdf2('a', 'b', 600_000, 64, 'sha512', () => undefined);
  let sum = 0;
  for (let a = 0; a < 60; a++) for (const each of functions) sum += each(a);
  process.stdout.write(`answered ${typeof sum} ${held.length}\n`);
  process.exit(3);
}, 50);
