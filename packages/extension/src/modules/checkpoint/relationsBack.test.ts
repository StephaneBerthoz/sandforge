import { describe, expect, it } from 'vitest';

import { relationsNotBack } from './relationsBack.js';

const relation = (n: number): string => `07k${String(n).padStart(12, '0')}AAA`;
const contact = (n: number): string => `003${String(n).padStart(12, '0')}AAA`;

/** What went with the contacts: a relation each, by the page. */
function along(...pages: number[][]) {
  const asked: string[] = [];
  return {
    asked,
    pages: async function* (objectApiName: string) {
      asked.push(objectApiName);
      for (const page of pages) {
        yield await Promise.resolve(page.map((n) => ({ id: relation(n), parent: contact(n) })));
      }
    },
  };
}

/** An org that holds the relations of `live`. */
function orgOf(...live: number[]) {
  const statements: string[] = [];
  return {
    statements,
    query: (soql: string) => {
      statements.push(soql);
      return Promise.resolve({
        totalSize: live.length,
        done: true,
        records: live.filter((n) => soql.includes(relation(n))).map((n) => ({ Id: relation(n) })),
      });
    },
  };
}

describe('the relations an undo counts as come back, read again', () => {
  it('names those the org does not hold, of the records that came back alone', async () => {
    const org = orgOf(1, 3);
    const went = along([1, 2], [3, 4, 5]);

    expect(await relationsNotBack(org, went, (id) => id !== contact(5))).toEqual([
      relation(2),
      relation(4),
    ]);
    expect(went.asked).toEqual(['AccountContactRelation']);
    expect(org.statements.join(' ')).not.toContain(relation(5));
  });

  it('asks the org nothing when none went with what came back', async () => {
    const org = orgOf();
    expect(await relationsNotBack(org, along([1, 2]), () => false)).toEqual([]);
    expect(await relationsNotBack(org, along(), () => true)).toEqual([]);
    expect(org.statements).toEqual([]);
  });

  it('lets a refused read through, for the undo to say it could not be read', async () => {
    const org = { query: () => Promise.reject(new Error('refused')) };
    await expect(relationsNotBack(org, along([1]), () => true)).rejects.toThrow('refused');
  });
});
