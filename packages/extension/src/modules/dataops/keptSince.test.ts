import { describe, expect, it } from 'vitest';

import {
  countKept,
  isSideName,
  keptSinceIn,
  laidOver,
  latestGivenBack,
  sinceSideOf,
  withLatest,
  type SinceLine,
} from './keptSince.js';

const ONE = '003000000000001';
const TWO = '003000000000002';

/** `batches`, one after the other. */
async function* inBatches<T>(...batches: T[][]): AsyncGenerator<T[]> {
  yield* batches;
}

/** What is kept, read from lines of one batch each. */
const keptOf = (...lines: SinceLine[]) =>
  keptSinceIn(inBatches(...lines.map((line) => [line as unknown as Record<string, unknown>])));

describe('what a snapshot keeps of records changed since', () => {
  it('is kept under a name no object can have', () => {
    expect(sinceSideOf('Contact')).toBe('_since_Contact');
    expect(isSideName(sinceSideOf('Contact'))).toBe(true);
    expect(isSideName('Contact')).toBe(false);
  });

  it('is nothing of a contact a line says only what the run left on', async () => {
    const kept = await keptOf(
      { Id: ONE, left: { Email: 'a' }, refused: true },
      { Id: TWO, left: { Email: 'b' } },
      { Id: TWO, now: { Email: 'c' } },
    );
    expect([...kept]).toEqual([[TWO, { Id: TWO, now: { Email: 'c' } }]]);
  });

  it('is nothing of what a run sent on any of them', async () => {
    expect((await keptOf({ Id: '', made: '0badf00d', whole: true })).size).toBe(0);
  });

  it('is what the last line of a record says of each field, whichever length its Id is written in', async () => {
    const kept = await keptOf(
      { Id: `${ONE}AAA`, now: { Phone: '1', LastName: 'Ash' }, sent: { Email: 'a' } },
      { Id: TWO, unsure: { Phone: '2' } },
      { Id: ONE, now: { Phone: '11' }, sent: { Phone: 'b' } },
    );
    expect(kept.get(ONE)).toMatchObject({
      now: { Phone: '11', LastName: 'Ash' },
      sent: { Email: 'a', Phone: 'b' },
    });
    expect(kept.get(TWO)).toEqual({ Id: TWO, unsure: { Phone: '2' } });
    expect((await keptSinceIn(null)).size).toBe(0);
  });

  it('no longer holds in doubt a field someone typed in after', async () => {
    const kept = await keptOf(
      { Id: ONE, unsure: { Phone: '1', Email: 'e' } },
      { Id: ONE, now: { Phone: '2' } },
    );
    expect(kept.get(ONE)).toEqual({ Id: ONE, now: { Phone: '2' }, unsure: { Email: 'e' } });
  });

  it('is laid over the rows, an emptied field too, and only over the fields they hold', async () => {
    const kept = await keptOf(
      { Id: ONE, now: { Phone: null, Fax: '9' } },
      { Id: TWO, unsure: { Phone: '8' } },
    );
    const rows = [
      { Id: `${ONE}AAA`, Phone: '1', LastName: 'Ash' },
      { Id: `${TWO}AAA`, Phone: '2', LastName: 'Elm' },
    ];
    expect(withLatest(rows, kept)).toEqual([
      { Id: `${ONE}AAA`, Phone: null, LastName: 'Ash' },
      { Id: `${TWO}AAA`, Phone: '2', LastName: 'Elm' },
    ]);
    expect(rows[0].Phone).toBe('1');
  });

  it('is laid over again at each pass over the rows', async () => {
    const over = laidOver(
      { [Symbol.asyncIterator]: () => inBatches([{ Id: ONE, Phone: '1' }], [{ Id: TWO }]) },
      { [Symbol.asyncIterator]: () => inBatches([{ Id: ONE, now: { Phone: '11' } }]) },
    );
    for (let pass = 0; pass < 2; pass++) {
      const rows = [];
      for await (const batch of over) rows.push(...batch);
      expect(rows).toEqual([{ Id: ONE, Phone: '11' }, { Id: TWO }]);
    }
  });

  it('is counted, and said by a restore, those in doubt apart', async () => {
    const kept = await keptOf(
      { Id: ONE, now: { Phone: '1' } },
      { Id: TWO, unsure: { Phone: '2' } },
      { Id: '003000000000003', sent: { Phone: 'c' } },
    );
    const none = () => false;
    expect(countKept(kept, { latest: 2 }, none)).toEqual({ latest: 3, unsure: 1 });
    expect(countKept(new Map(), { latest: 0 }, none)).toEqual({ latest: 0 });

    expect(latestGivenBack({ latest: 0 })).toBe('');
    expect(latestGivenBack({ latest: 3 })).toBe(
      '; 3 of them had changed between the snapshot and their masking, and hold the values they ' +
        'held last',
    );
    expect(latestGivenBack({ latest: 0, unsure: 1 })).toMatch(
      /^; 1 held other values in some fields when they were masked, .*those fields hold their first ones, and an export/,
    );
  });

  it('is not counted of a record the restore left short of it', async () => {
    const kept = await keptOf(
      { Id: ONE, now: { Phone: '1', Fax: '2' }, unsure: { Email: 'e' } },
      { Id: TWO, now: { Phone: '3' } },
    );
    const shortOf = (id: string, field: string) => (of: string, fields: readonly string[]) =>
      of === id && fields.includes(field);
    expect(countKept(kept, { latest: 0 }, shortOf(ONE, 'Fax'))).toEqual({ latest: 1, unsure: 1 });
    expect(countKept(kept, { latest: 0 }, shortOf(ONE, 'Email'))).toEqual({ latest: 2 });
  });
});
