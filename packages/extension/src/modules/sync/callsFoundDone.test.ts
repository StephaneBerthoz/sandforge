import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CallsFoundDone } from './callsFoundDone.js';
import { CallsOut, callsOutIn, namedRows, type CallGoing } from './callsOut.js';

const ORG = '00D000000000001EAA';
const RUN = { orgId: ORG, runId: 'undo of em-1' };
const IDS = ['003000000000001AAA', '003000000000002AAA', '003000000000003AAA'];

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sandforge-found-done-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A call of a run that was killed while it was out. */
function left(call: Partial<CallGoing> = {}, runId = RUN.runId): void {
  new CallsOut({ orgId: ORG, runId, by: 'emptyUndo' }, { dir }).noted({
    doing: 'undelete',
    objectApiName: 'Contact',
    rows: IDS.length,
    sent: namedRows(IDS),
    ...call,
  });
}
const still = (): number => callsOutIn(ORG, { dir }).length;

describe('a call left without an answer, as the attempt after it finds it', () => {
  it('is over once every record it names is found as it was to leave it', () => {
    left();
    const before = new CallsFoundDone(RUN, { dir });

    before.found('undelete', 'Contact', IDS.slice(0, 2));
    before.forget();
    expect(still()).toBe(1);

    // By their fifteen characters too, as some answers name a record.
    before.found('undelete', 'Contact', [IDS[2].slice(0, 15)]);
    before.forget();
    expect(still()).toBe(0);
  });

  it('is over when the org refuses this attempt the records it did not find so', () => {
    left();
    const before = new CallsFoundDone(RUN, { dir });
    before.refused('undelete', 'Contact', [IDS[0]]);
    before.found('undelete', 'Contact', IDS.slice(1));
    before.forget();
    expect(still()).toBe(0);
  });

  it('may still run while no record of it was found so, though the org refuses them all', () => {
    left();
    const before = new CallsFoundDone(RUN, { dir });
    before.refused('undelete', 'Contact', IDS);
    before.forget();
    expect(still()).toBe(1);
  });

  it('may still run once this attempt wrote one of its records itself', () => {
    left();
    const before = new CallsFoundDone(RUN, { dir });
    before.found('undelete', 'Contact', IDS.slice(0, 2));
    before.done('undelete', 'Contact', [IDS[2]]);
    before.found('undelete', 'Contact', IDS);
    before.forget();
    expect(still()).toBe(1);
  });

  it('is told by what it does, by its object and by its run', () => {
    left();
    left({ doing: 'update' });
    left({ objectApiName: 'Account' });
    left({}, 'undo of em-2');
    const before = new CallsFoundDone(RUN, { dir });
    before.found('undelete', 'Contact', IDS);
    before.forget();
    expect(
      callsOutIn(ORG, { dir }).map(({ doing, objectApiName }) => [doing, objectApiName]),
    ).toEqual(
      expect.arrayContaining([
        ['update', 'Contact'],
        ['undelete', 'Account'],
        ['undelete', 'Contact'],
      ]),
    );
    expect(still()).toBe(3);
  });

  it('says nothing of one that names no record, nor of one noted since the attempt began', () => {
    left({ sent: undefined });
    const before = new CallsFoundDone(RUN, { dir });
    left();
    before.found('undelete', 'Contact', IDS);
    before.forget();
    expect(still()).toBe(2);
  });

  it('stops nothing when the notes cannot be read', () => {
    const file = join(dir, 'not-a-folder');
    writeFileSync(file, '');
    expect(() => {
      const before = new CallsFoundDone(RUN, { dir: file });
      before.found('undelete', 'Contact', IDS);
      before.forget();
    }).not.toThrow();
  });
});
