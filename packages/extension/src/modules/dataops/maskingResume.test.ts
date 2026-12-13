import { describe, expect, it } from 'vitest';

import { sentValuesDigest, unconfirmedRowOf } from './MaskingCheckpointStore.js';
import { alreadyMaskedOf, alreadyMaskedSentence, heldInOrg } from './maskingResume.js';

/** The `n`-th contact id. */
function idOf(n: number): string {
  return `003${String(n).padStart(12, '0')}AAA`;
}

/** What a call sent for `count` contacts: a masked email each. */
function sentRows(count: number) {
  return Array.from({ length: count }, (_, i) =>
    unconfirmedRowOf({ Id: idOf(i + 1), Email: `masked${i + 1}@example.invalid` }),
  ).flat();
}

describe('maskingResume — what a resume reads back of the call a run stopped during', () => {
  it('counts the rows the org holds as the call sent them, reading them by Id 200 at a time', async () => {
    const statements: string[] = [];
    // 450 rows sent; the org took the first 300, never had the next 100,
    // and deleted the last 50 since.
    const org = new Map(
      Array.from({ length: 400 }, (_, i) => [
        idOf(i + 1),
        {
          Id: idOf(i + 1),
          Email: i < 300 ? `masked${i + 1}@example.invalid` : `p${i}@example.com`,
        },
      ]),
    );
    const read = async (soql: string) => {
      statements.push(soql);
      const ids = /\bId IN \(([^)]*)\)/
        .exec(soql)?.[1]
        .split(', ')
        .map((id) => id.slice(1, -1));
      return (ids ?? []).flatMap((id) => (org.has(id) ? [org.get(id)!] : []));
    };

    expect(await heldInOrg(read, 'Contact', sentRows(450))).toBe(300);

    expect(statements).toHaveLength(3);
    expect(statements[0]).toMatch(/^SELECT Id, Email FROM Contact WHERE Id IN \('003/);
    expect(statements.map((soql) => soql.split("', '").length)).toEqual([200, 200, 50]);
  });

  it('compares what the org holds without its edge spaces, as a resume does', async () => {
    const [row] = sentRows(1);
    const read = async () => [{ Id: idOf(1), Email: '  masked1@example.invalid ' }];
    expect(sentValuesDigest({ Email: 'masked1@example.invalid' }, ['Email'])).toBe(row.digest);
    expect(await heldInOrg(read, 'Contact', [row])).toBe(1);
  });

  it('says it does not know when the org refuses the read, rather than none', async () => {
    const read = async () => {
      throw new Error("INVALID_FIELD: No such column 'Email' on entity 'Contact'.");
    };
    expect(await heldInOrg(read, 'Contact', sentRows(3))).toBeNull();
  });

  it('reads nothing of a field or an object whose name would not go into a statement as it is', async () => {
    const statements: string[] = [];
    const read = async (soql: string) => {
      statements.push(soql);
      return [];
    };
    const [row] = sentRows(1);
    expect(
      await heldInOrg(read, 'Contact', [{ ...row, fields: ['Email) FROM User --'] }]),
    ).toBeNull();
    expect(await heldInOrg(read, 'Contact WHERE', [row])).toBeNull();
    expect(statements).toEqual([]);
  });

  it('reads nothing when there is nothing to read back', async () => {
    const read = async () => {
      throw new Error('not read');
    };
    expect(await heldInOrg(read, 'Contact', [])).toBe(0);
  });

  it('sums what each object read back, and says nothing of a run that read none back', () => {
    expect(
      alreadyMaskedOf([
        { readBack: 200, alreadyMasked: 150 },
        { readBack: 0 },
        { readBack: 100, alreadyMasked: 100 },
      ]),
    ).toEqual({ alreadyMasked: 250 });
    expect(alreadyMaskedOf([{ readBack: 50 }])).toEqual({ alreadyMasked: 0 });
    expect(alreadyMaskedOf([{}, { readBack: 0, alreadyMasked: 0 }])).toEqual({});
  });

  it('says how many of the rows read back already held what the call had sent, or that none did', () => {
    expect(alreadyMaskedSentence([{ readBack: 200, alreadyMasked: 200 }])).toBe(
      ' 200 of the 200 record(s) read back by Id already held what the call had sent, and were ' +
        'not written again.',
    );
    expect(alreadyMaskedSentence([{ readBack: 120 }, { readBack: 80, alreadyMasked: 30 }])).toBe(
      ' 30 of the 200 record(s) read back by Id already held what the call had sent, and were ' +
        'not written again.',
    );
    expect(alreadyMaskedSentence([{ readBack: 200 }])).toBe(
      ' None of the 200 record(s) read back by Id held what the call had sent.',
    );
    expect(alreadyMaskedSentence([{}])).toBe('');
  });
});
