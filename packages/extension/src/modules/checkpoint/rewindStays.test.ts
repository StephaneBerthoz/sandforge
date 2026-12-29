import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { addStays } from './rewindStays.js';
import { RecordKeySet } from './spooledRunRecords.js';

const id = (prefix: string, n: number): string => `${prefix}${String(n).padStart(12, '0')}AAA`;

function keys(...ids: string[]): RecordKeySet {
  const held = new RecordKeySet();
  for (const one of ids) held.add(one);
  return held;
}

describe('addStays', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rewind-stays-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A file of what goes along, as a plan writes it: each record, and the key of the one it goes with. */
  function going(name: string, pairs: ReadonlyArray<readonly [string, string]>): { file: string } {
    const file = join(dir, `${name}.along.ndjson`);
    writeFileSync(
      file,
      pairs
        .map(([one, parent]) => `${JSON.stringify({ Id: one, parent: parent.slice(0, 15) })}\n`)
        .join(''),
    );
    return { file };
  }

  it('adds the records a removal left that others were to go with, and no other', async () => {
    const along = [
      going('Contact', [
        [id('003', 1), id('001', 1)],
        [id('003', 2), id('001', 2)],
      ]),
      going('Task', [[id('00T', 1), id('003', 9)]]),
    ];
    const left = new Map([
      // The third account was left as well, with nothing to go with it.
      ['Account', keys(id('001', 1), id('001', 3))],
      ['Contact', keys(id('003', 9))],
    ]);
    const stays = new RecordKeySet();

    expect(await addStays(stays, { along, left })).toBe(true);

    expect(stays.has(id('001', 1))).toBe(true);
    expect(stays.has(id('003', 9))).toBe(true);
    expect(stays.size).toBe(2);
  });

  it('says it added nothing once they are all among them, or when the removal left none', async () => {
    const along = [going('Contact', [[id('003', 1), id('001', 1)]])];
    const stays = keys(id('001', 1));

    expect(await addStays(stays, { along, left: new Map([['Account', keys(id('001', 1))]]) })).toBe(
      false,
    );
    expect(await addStays(new RecordKeySet(), { along, left: new Map() })).toBe(false);
    expect(
      await addStays(new RecordKeySet(), {
        along,
        left: new Map([['Account', keys(id('001', 7))]]),
      }),
    ).toBe(false);
  });
});
