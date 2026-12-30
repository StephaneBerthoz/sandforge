import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ReplayMappingStore } from './ReplayMappingStore.js';
import { referenceIdMappingFileName } from './SasReferenceIdMappingStore.js';

/** The Organization Id the replays' file is named by, and the id the org is registered under. */
const ORGANIZATION = '00D000000000001';
const REGISTERED = 'org-dev';
const ACCOUNT = '001000000000001AAA';
/** A process that is not running: the window whose replay was killed. */
const GONE = 2_147_483_646;

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sandforge-replay-mapping-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('ReplayMappingStore', () => {
  it('tells every load under the id the org is registered by, one killed as its first call went included', async () => {
    const store = new ReplayMappingStore(dir, { orgId: ORGANIZATION }, REGISTERED);
    await store.persist(new Map([['Account-1', ACCOUNT]]), {
      created: [{ objectApiName: 'Account', referenceIds: ['Account-1'] }],
      startedAt: new Date('2026-10-01T09:00:00.000Z'),
      earlier: { settled: [] },
    });
    const started = '2099-10-01T10:00:00.000Z';
    fs.writeFileSync(
      path.join(
        dir,
        referenceIdMappingFileName(ORGANIZATION).replace(
          /\.json$/,
          `.load-${Date.parse(started)}.ndjson`,
        ),
      ),
      [
        { journal: { startedAt: started, pid: GONE } },
        { at: '2099-10-01T10:00:01.000Z', object: 'Contact', sending: 3 },
      ]
        .map((line) => `${JSON.stringify(line)}\n`)
        .join(''),
    );

    expect((await store.recorded())?.orgId).toBe(REGISTERED);
    expect((await store.recordedLoads()).map((load) => load.orgId)).toEqual([REGISTERED]);
    const loads = await store.loadsToTakeBack();
    expect(loads.map((load) => [load.orgId, load.callsAlone])).toEqual([
      [REGISTERED, true],
      [REGISTERED, undefined],
    ]);
  });
});
