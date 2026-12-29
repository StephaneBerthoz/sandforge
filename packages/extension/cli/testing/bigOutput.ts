/**
 * A script for `wholeOutput.test.ts`, which ends as every script does.
 *
 * `loose <bytes>` and `whole <bytes>` write that many bytes to stdout, then
 * end at once with `process.exit()` — through `holdOutputWhole` unless loose.
 *
 * `call-left <bytes>` is a run that made a call of jsforce whose promise never
 * settled: the timer jsforce sets on it is still there as `main` returns. It
 * answers in JSON, of that many bytes, writes a line of its progress before
 * and after, and says on stderr that it went to its end.
 */
import { holdOutputWhole } from '../wholeOutput.js';

/** How long jsforce waits for an answer before it gives a call up. */
const HALF_AN_HOUR_MS = 1_800_000;

const [mode, size] = process.argv.slice(2);
const written = 'x'.repeat(Number(size));

/** What the run left behind does. */
async function main(): Promise<void> {
  setTimeout(() => undefined, HALF_AN_HOUR_MS);
  for (const step of [1, 2, 3]) {
    process.stdout.write(`${JSON.stringify({ step, written })}\n`);
    // Each step sends its calls before the next one says anything.
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  process.stderr.write('went to its end\n');
}

if (mode !== 'loose') holdOutputWhole();
if (mode === 'call-left') {
  void main().then(() => process.exit(process.exitCode ?? 0));
} else {
  process.stdout.write(written);
  process.exit(0);
}
