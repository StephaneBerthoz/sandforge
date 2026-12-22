/**
 * A script for `sfSession.exit.test.ts`: loads the org `dev` through the `sf`
 * of its PATH, and says `written` on stdout once that sf has written the
 * org's token to a file of the temp folder. `exit` then leaves with
 * `process.exit(1)`, as a command refused by its other org leaves; `wait`
 * goes on to the end of the load, and is stopped by a signal; `hear` does so
 * with a listener of its own on the stop signals, as a command that ends
 * cleanly has one, and says `heard` as it comes, then `loaded`.
 */
import { readdirSync, readFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadOrg } from '../sfSession.js';
import { STOP_SIGNALS } from '../stopSignals.js';

const [mode] = process.argv.slice(2);

/** Whether a run of sf has written a token to its file. */
function tokenWritten(): boolean {
  return readdirSync(tmpdir())
    .filter((name) => name.startsWith('sandforge-sf-'))
    .some((name) => {
      try {
        return readFileSync(join(tmpdir(), name, 'stdout.json'), 'utf8').includes('accessToken');
      } catch {
        return false;
      }
    });
}

if (mode === 'hear') {
  for (const signal of STOP_SIGNALS) process.on(signal, () => writeSync(1, 'heard\n'));
}
loadOrg('dev').then(
  () => writeSync(1, 'loaded\n'),
  (err: unknown) => writeSync(2, `${String(err)}\n`),
);
const watching = setInterval(() => {
  if (!tokenWritten()) return;
  clearInterval(watching);
  writeSync(1, 'written\n');
  if (mode === 'exit') process.exit(1);
}, 20);
