import { describe, expect, it, vi } from 'vitest';

import {
  everyMaskingTold,
  maskingsNotified,
  maskingsSaid,
  tellingMaskings,
  type MaskingsTold,
} from './maskingsTold.js';

/** A store that says `lines`, and keeps what it is told in `calls`. */
function store(calls: string[], name: string, lines: string[] = []): MaskingsTold {
  const kept =
    (what: string) =>
    async (...args: unknown[]): Promise<void> => {
      calls.push(`${name} ${what} ${JSON.stringify(args)}`);
    };
  return {
    before: vi.fn(kept('before')),
    beforeUndelete: vi.fn(kept('beforeUndelete')),
    beforeCreate: vi.fn(kept('beforeCreate')),
    goneThrough: () => ['Contact', name],
    madeAgain: (ids) => void calls.push(`${name} madeAgain ${ids.join()}`),
    rehearsed: () => [],
    touched: lines.length > 0,
    lines: () => lines,
    notices: () => lines.map((line) => ({ code: line.toUpperCase(), params: { store: 1 } })),
    sentence: () => lines.map((line) => `; ${line}`).join(''),
  };
}

describe('the maskings of several stores', () => {
  it('are told as one, and say a sentence two of them say once', async () => {
    const calls: string[] = [];
    const told = everyMaskingTold([
      store(calls, 'window', ['a run starts over']),
      undefined,
      store(calls, 'disk', ['a run starts over', 'a set masks them again']),
    ]);

    await told?.before('Contact', [{ id: '003000000000001' }], false, '2026-01-01T00:00:00.000Z');
    told?.madeAgain(['003000000000002']);

    expect(calls).toEqual([
      'window before ["Contact",[{"id":"003000000000001"}],false,"2026-01-01T00:00:00.000Z"]',
      'disk before ["Contact",[{"id":"003000000000001"}],false,"2026-01-01T00:00:00.000Z"]',
      'window madeAgain 003000000000002',
      'disk madeAgain 003000000000002',
    ]);
    expect(told?.touched).toBe(true);
    expect(told?.goneThrough()).toEqual(['Contact', 'window', 'disk']);
    expect(told?.sentence(undefined, true)).toBe('; a run starts over; a set masks them again');
    expect(maskingsSaid(told, 'page', false)).toEqual([
      'A run starts over.',
      'A set masks them again.',
    ]);
    // Each sentence goes with the code the panel words it by, said once as well.
    expect(maskingsNotified(told, 'page')).toEqual([
      { message: 'A run starts over.', code: 'A RUN STARTS OVER', params: { store: 1 } },
      { message: 'A set masks them again.', code: 'A SET MASKS THEM AGAIN', params: { store: 1 } },
    ]);
  });

  it('are none when no store is given', () => {
    expect(everyMaskingTold([undefined, undefined])).toBeUndefined();
    expect(maskingsSaid(undefined, 'page', false)).toEqual([]);
    expect(maskingsNotified(undefined, 'page')).toEqual([]);
  });
});

describe('what an act that gives values back writes an org through', () => {
  const heldAt = '2026-02-01T00:00:00.000Z';

  it('tells each record before it is written, brought back, or comes back with another', async () => {
    const calls: string[] = [];
    // An org that takes no insert, as a removal's.
    const org = {
      update: async (objectApiName: string, _records: Array<Record<string, unknown>>) => {
        calls.push(`org update ${objectApiName}`);
        return [];
      },
    };
    const writes = tellingMaskings(
      store(calls, 'window'),
      org,
      async (ids) => void calls.push(`org undelete ${ids.join()}`),
      { heldAt },
    );

    await writes.org.update('Contact', [{ Id: '003000000000001', Email: 'a@example.com' }]);
    await writes.alongside?.(['003000000000003']);
    await writes.undelete(['001000000000002']);

    expect(calls).toEqual([
      `window before ["Contact",[{"id":"003000000000001","fields":["Email"]}],false,"${heldAt}"]`,
      'org update Contact',
      `window beforeUndelete [["003000000000003"],null,"${heldAt}"]`,
      `window beforeUndelete [["001000000000002"],null,"${heldAt}"]`,
      'org undelete 001000000000002',
    ]);
    expect(writes.org).not.toHaveProperty('create');
  });

  it('writes nothing it could not tell', async () => {
    const update = vi.fn();
    const maskings = {
      ...store([], 'disk'),
      before: async () => Promise.reject(new Error('the disk is full')),
    };
    const { org } = tellingMaskings(maskings, { update }, async () => []);

    await expect(org.update('Contact', [{ Id: '003000000000001', Email: 'x' }])).rejects.toThrow(
      'the disk is full',
    );
    expect(update).not.toHaveBeenCalled();
  });

  it('is the org as it is when no masking is given', () => {
    const org = { update: async () => [] };
    const undelete = async (): Promise<unknown> => [];

    expect(tellingMaskings(undefined, org, undelete, { heldAt })).toEqual({ org, undelete });
  });
});
