/**
 * A script for the tests of what a runner lets out of a line a script has
 * not ended (`scriptRunner.test.ts`). `open` says a whole line, then its
 * argument with no line end, and ends; `open-wait` says `waiting` on a line
 * of its own and its argument with no line end, at once, and waits until it
 * is stopped, saying nothing more; `bar` redraws a line, each of its arguments
 * ended by a carriage return, a piece at a time, then says `done`.
 */
import { onStopSignal, stopExitCode } from '../stopSignals.js';

const [mode, ...rest] = process.argv.slice(2);
const text = rest[0] ?? '';

if (mode === 'open') {
  process.stderr.write(`whole line\n${text}`);
} else if (mode === 'open-wait') {
  const waiting = setInterval(() => undefined, 1_000);
  onStopSignal((signal) => {
    clearInterval(waiting);
    process.exitCode = stopExitCode(signal);
  });
  process.stderr.write(`waiting\n${text}`);
} else {
  const redraws = [...rest];
  const next = (): void => {
    const step = redraws.shift();
    if (step === undefined) {
      process.stderr.write('done\n');
      return;
    }
    process.stderr.write(`${step}\r`);
    setTimeout(next, 20);
  };
  next();
}
