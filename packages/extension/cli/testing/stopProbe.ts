/**
 * A script for the tests of how a script of this folder is started and stopped
 * (`scriptRunner.test.ts`), hearing its stop signals as every command
 * of this folder does. `exit` prints its arguments, the command that relays
 * its lines and the list of what a reset gave back when it is told one, and
 * ends, its stop signals still heard;
 * `wait` says so on stderr and waits until it is stopped, says what stopped
 * it in the words a command says it in, then leaves as a run stopped by that
 * signal leaves; `say` says each of its arguments on stderr, a line each, in
 * two pieces cut inside its first line, as a long line comes in two chunks;
 * `ask` asks the command that started it, given its arguments, and prints what
 * it was answered, or null when that command answers nothing; `ask-gone` does
 * so once that command let go of it.
 */
import { ANONYMIZATION_ENV } from '@sandforge/shared';
import { GIVEN_BACK_VARIABLE, RELAYED_BY_VARIABLE } from '../scriptRunner.js';
import { ASKS_CALLER_VARIABLE, callerAsked } from '../askedByCaller.js';
import { onStopSignal, secondStopWords, stopExitCode } from '../stopSignals.js';

const [mode, ...rest] = process.argv.slice(2);

if (mode === 'exit') {
  onStopSignal(() => undefined);
  process.stdout.write(
    `${JSON.stringify({
      args: rest,
      ipc: typeof process.send === 'function',
      relayedBy: process.env[RELAYED_BY_VARIABLE] ?? null,
      givenBack: process.env[GIVEN_BACK_VARIABLE] ?? null,
      anonymization: process.env[ANONYMIZATION_ENV] ?? null,
    })}\n`,
  );
} else if (mode === 'ask' || mode === 'ask-gone') {
  onStopSignal(() => undefined);
  const asked = callerAsked()?.({ rest }) ?? Promise.resolve(null);
  if (mode === 'ask-gone') process.disconnect();
  void asked.then((answer) => {
    process.stdout.write(
      `${JSON.stringify({ answer, asks: process.env[ASKS_CALLER_VARIABLE] ?? null })}\n`,
    );
  });
} else if (mode === 'say') {
  const text = rest.map((line) => `${line}\n`).join('');
  const cut = Math.floor((rest[0]?.length ?? 0) / 2);
  process.stderr.write(text.slice(0, cut));
  setTimeout(() => process.stderr.write(text.slice(cut)), 50);
} else {
  const waiting = setInterval(() => undefined, 1_000);
  onStopSignal((signal) => {
    clearInterval(waiting);
    process.stderr.write(`stopped by ${signal} (${secondStopWords(signal)})\n`);
    process.exitCode = stopExitCode(signal);
  });
  process.stderr.write('waiting\n');
}
