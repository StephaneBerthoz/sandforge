import { describe, expect, it, vi } from 'vitest';

import { approximateCount, orgFigures, type FiguresConnection } from './orgFigures.js';

function connection(answer: () => unknown): FiguresConnection & { asked: string[] } {
  const asked: string[] = [];
  return {
    version: '64.0',
    asked,
    request: vi.fn(async (url: string) => {
      asked.push(url);
      return answer();
    }),
  } as unknown as FiguresConnection & { asked: string[] };
}

const FIGURES = {
  sObjects: [
    { name: 'Contact', count: 12_000 },
    { name: 'Asset', count: 40 },
  ],
};

const TIMED_OUT = Object.assign(new Error('Your query request was running for too long.'), {
  errorCode: 'QUERY_TIMEOUT',
});

describe('orgFigures', () => {
  it('reads those of every object in one request, or of the objects named', async () => {
    const conn = connection(() => FIGURES);
    expect((await orgFigures(conn))?.get('Asset')).toBe(40);
    await orgFigures(conn, ['Contact', 'Asset']);
    expect(conn.asked).toEqual([
      '/services/data/v64.0/limits/recordCount',
      '/services/data/v64.0/limits/recordCount?sObjects=Contact,Asset',
    ]);
  });

  it('gives none of an answer that does not read as figures', async () => {
    expect((await orgFigures(connection(() => 'busy')))?.size ?? 0).toBe(0);
  });
});

describe('approximateCount', () => {
  it('stands in for a count the org gave up on, and says so', async () => {
    const said: string[] = [];
    const count = await approximateCount(
      connection(() => FIGURES),
      'Contact',
      TIMED_OUT,
      (line) => said.push(line),
    );
    expect(count).toBe(12_000);
    expect(said[0]).toContain('approximate');
  });

  it('asks nothing for another refusal, and gives none when the org refuses the figure too', async () => {
    const conn = connection(() => FIGURES);
    const refused = Object.assign(new Error('no'), { errorCode: 'INVALID_TYPE' });
    expect(await approximateCount(conn, 'Contact', refused, () => undefined)).toBeUndefined();
    expect(conn.asked).toEqual([]);

    const said: string[] = [];
    const none = await approximateCount(
      connection(() => {
        throw new Error('NOT_FOUND');
      }),
      'Contact',
      TIMED_OUT,
      (line) => said.push(line),
    );
    expect(none).toBeUndefined();
    expect(said[0]).toContain('was not read');
  });
});
