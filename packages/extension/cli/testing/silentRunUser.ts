/**
 * A script for `wholeOutput.test.ts`: a run that asked who the session is of
 * a target that never answers, then ended. It goes as `sandforge-sync` and
 * `sandforge-seed` go once `main` returns, with `process.exit()` — unless its
 * first argument is `left`, which leaves it to whatever is still pending. As
 * its process ends, it writes to stdout whether the read was still waited for.
 */
import { writeSync } from 'node:fs';
import { keepRunUser } from '../../src/modules/sync/runUser.js';

const [mode] = process.argv.slice(2);
keepRunUser({ runUser: () => undefined }, () => new Promise(() => undefined), 'silent target');
process.on('exit', () => {
  // The read is bounded by a timer, there until the target is given up.
  writeSync(1, String(process.getActiveResourcesInfo().includes('Timeout')));
});
if (mode !== 'left') process.exit(process.exitCode ?? 0);
