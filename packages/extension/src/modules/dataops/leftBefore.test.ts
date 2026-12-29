import { describe, expect, it, vi } from 'vitest';

import type { DataOpsAnonymizationRule } from '@sandforge/shared';
import { holdsNothingToMask, noLongerToMask, type LeftBeforeReads } from './leftBefore.js';

const idOf = (n: number): string => `003${String(n).padStart(12, '0')}`;

function rule(
  fieldApiName: string,
  method: DataOpsAnonymizationRule['method'],
  config: DataOpsAnonymizationRule['config'] = {},
): DataOpsAnonymizationRule {
  return { objectApiName: 'Contact', fieldApiName, method, config };
}

describe('holdsNothingToMask', () => {
  const rules = [
    rule('Email', 'fake'),
    rule('LastName', 'constant', { constantValue: 'Doe' }),
    rule('Birthdate', 'nullify'),
  ];

  it('says so of a record whose fields are empty, or hold what a masking writes', () => {
    expect(
      holdsNothingToMask(
        { Id: idOf(1), Email: 'ada.x7@example.invalid', LastName: 'Doe', Birthdate: null },
        rules,
      ),
    ).toBe(true);
  });

  it('says it of no record one field of which may be a real value', () => {
    const masked = { Id: idOf(1), Email: 'a@example.invalid', LastName: 'Doe', Birthdate: null };
    expect(holdsNothingToMask({ ...masked, Email: 'ada@corp-sample.test' }, rules)).toBe(false);
    // A list, each address of it made up, and one with an address left.
    const [made, left] = ['fake-0a1b2c3d@example.invalid', 'ada@corp-sample.test'];
    expect(holdsNothingToMask({ ...masked, Email: `${made}; ${made}` }, rules)).toBe(true);
    expect(holdsNothingToMask({ ...masked, Email: `${made}; ${left}` }, rules)).toBe(false);
    expect(holdsNothingToMask({ ...masked, LastName: 'Lovelace' }, rules)).toBe(false);
    expect(holdsNothingToMask({ ...masked, Birthdate: '1984-03-09' }, rules)).toBe(false);
    // A made-up name reads as a name, and a text with an address in it is no address.
    expect(holdsNothingToMask({ FirstName: 'Ada' }, [rule('FirstName', 'fake')])).toBe(false);
    for (const method of ['redact', 'shuffle'] as const) {
      const text = { Description: 'Ada, a@example.invalid' };
      expect(holdsNothingToMask(text, [rule('Description', method)])).toBe(false);
    }
  });
});

describe('noLongerToMask', () => {
  const EMAIL = [rule('Email', 'fake')];
  function readsOf(over: Partial<LeftBeforeReads> = {}): LeftBeforeReads {
    return {
      fields: async () => ({ select: 'Id, Email', rulesOf: () => EMAIL }),
      rows: async () => [],
      stopped: () => false,
      log: vi.fn(),
      ...over,
    };
  }

  it('gives the records deleted since, and those that hold nothing to mask, two hundred a read', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => idOf(i + 1));
    const rows = vi.fn(async (soql: string) =>
      // The org answers with Ids of eighteen characters.
      [
        { Id: `${idOf(1)}AAA`, Email: 'ada@corp-sample.test' },
        { Id: `${idOf(2)}AAA`, Email: 'x@example.invalid' },
        { Id: `${idOf(250)}AAA`, Email: 'bob@corp-sample.test' },
      ].filter((row) => soql.includes(row.Id.slice(0, 15))),
    );

    const settled = await noLongerToMask('Contact', ids, readsOf({ rows }));

    expect(rows).toHaveBeenCalledTimes(2);
    expect(rows.mock.calls[0]?.[0]).toMatch(/^SELECT Id, Email FROM Contact WHERE Id IN \('003/);
    expect(settled).toHaveLength(248);
    expect(settled).not.toContain(idOf(1));
    expect(settled).not.toContain(idOf(250));
  });

  it('gives none the org would not read, and says so without a value', async () => {
    const log = vi.fn();
    const rows = async (): Promise<never> => {
      throw new Error('QUERY_TIMEOUT: too long');
    };

    expect(await noLongerToMask('Contact', [idOf(1)], readsOf({ rows, log }))).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('stay counted'));
  });

  it('reads nothing once the run is to make no call more', async () => {
    const rows = vi.fn(async () => []);
    expect(
      await noLongerToMask('Contact', [idOf(1)], readsOf({ rows, stopped: () => true })),
    ).toEqual([]);
    expect(rows).not.toHaveBeenCalled();
  });
});
