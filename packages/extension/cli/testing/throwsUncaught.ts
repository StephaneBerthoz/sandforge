/**
 * A command that throws where nothing waits for it, for `uncaughtSaid.test.ts`:
 * its output held as every script holds its own, an error of a listener or a
 * promise nobody waits for.
 */
import { holdOutputWhole } from '../wholeOutput.js';

holdOutputWhole();
const lost = (): Error => new Error('The connection to org.example.invalid was cut\nas it wrote.');
if (process.argv[2] === 'promise') {
  void Promise.reject(lost());
} else {
  setImmediate(() => {
    throw lost();
  });
}
// It has more to do: the error ends it, not the end of its work.
setTimeout(() => process.stdout.write('went on\n'), 60_000);
