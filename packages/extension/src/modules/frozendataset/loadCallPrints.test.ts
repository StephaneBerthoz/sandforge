import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CALL_PRINTS, CallPrintsOfRun, type WithCallPrints } from '../../core/common/callPrints.js';
import {
  dropLoadPrints,
  holdsPrintedCalls,
  journalOfPrints,
  keepLoadPrints,
  loadPrintsPath,
  withLoadPrints,
} from './loadCallPrints.js';
import type { CallsUnanswered } from './loadOpenCalls.js';

const AT = '2026-10-01T10:00:10.000Z';
const CALL = { objectApiName: 'Contact', rows: 1, at: AT };
const SETTLED = { ...CALL, settlement: { by: 'sweep' as const, settledAt: AT } };

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-load-prints-'));
  file = path.join(dir, 'referenceid-mapping.org-dev.load-1.prints.json');
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The load read back, with what its file of prints hands it. */
const readBack = (load: CallsUnanswered & WithCallPrints) => withLoadPrints(load, [file]);

/** The file as a load writes it before its call of one contact goes. */
const text = (): string =>
  new CallPrintsOfRun().sending('Contact', AT, [{ LastName: 'Lovelace' }]) ?? '';

describe('the prints of the rows of a load’s calls', () => {
  it('stand beside its journal, and name it', () => {
    const journal = path.join(dir, 'referenceid-mapping.org-dev.load-1.ndjson');
    expect(loadPrintsPath(journal)).toBe(file);
    expect(journalOfPrints(path.basename(file))).toBe('referenceid-mapping.org-dev.load-1.ndjson');
    expect(journalOfPrints('selection.json')).toBeUndefined();
  });

  it('are handed to the load read back while a REST call of it is open, and hold no value', async () => {
    await keepLoadPrints(file, text());

    expect(fs.readFileSync(file, 'utf8')).not.toContain('Lovelace');
    expect(fs.readdirSync(dir)).toEqual([path.basename(file)]);
    const load = await readBack({ inFlight: CALL });
    expect(load[CALL_PRINTS]).toEqual([
      expect.objectContaining({ objectApiName: 'Contact', at: AT }),
    ]);
    // Under a symbol: no answer, no log and no page carries them.
    expect(JSON.stringify(load)).toBe(JSON.stringify({ inFlight: CALL }));
  });

  it('are none of a load with no REST call open, of a file cut short, or of none', async () => {
    fs.writeFileSync(file, text());
    expect(await readBack({ inFlight: SETTLED })).toEqual({ inFlight: SETTLED });
    const job = { ...CALL, job: '750000000000001AAA' };
    expect(holdsPrintedCalls({ inFlight: job })).toBe(false);
    expect(holdsPrintedCalls({ unanswered: [CALL] })).toBe(true);
    fs.writeFileSync(file, text().slice(0, 40));
    expect((await readBack({ inFlight: CALL }))[CALL_PRINTS]).toBeUndefined();
    await dropLoadPrints(file);
    await dropLoadPrints(file);
    expect((await readBack({ inFlight: CALL }))[CALL_PRINTS]).toBeUndefined();
  });

  it('stop no call when the sas does not take them', async () => {
    const nowhere = path.join(dir, 'gone', 'load-1.prints.json');
    await expect(keepLoadPrints(nowhere, text())).resolves.toBeUndefined();
  });
});
