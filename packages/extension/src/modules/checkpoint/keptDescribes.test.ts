import { describe, expect, it, vi } from 'vitest';

import type { CompositeReader, DescribeAnswer } from './compositeQueries.js';
import { keepingDescribes } from './keptDescribes.js';

/** A reader that answers each describe with `answer`. */
function readerOf(answer: (modifiedSince?: string) => DescribeAnswer): {
  reader: CompositeReader;
  describe: ReturnType<typeof vi.fn>;
} {
  const describeCall = vi.fn(async (_object: string, modifiedSince?: string) =>
    answer(modifiedSince),
  );
  const reader = {
    lane: vi.fn(),
    tooling: vi.fn(),
    calls: () => describeCall.mock.calls.length,
    describe: describeCall,
  } as unknown as CompositeReader;
  return { reader, describe: describeCall };
}

describe('keepingDescribes', () => {
  it('keeps a describe answered in full, by object, and gives it without asking again', async () => {
    const { reader, describe: asked } = readerOf(() => ({ body: { name: 'Account' } }));
    const kept = keepingDescribes(reader);

    await kept.reader.describe('Account');

    expect(kept.bodies.get('Account')).toEqual({ name: 'Account' });
    expect(await kept.describeOf('Account')).toEqual({ name: 'Account' });
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('reads in full, once, an object answered unchanged since the date asked', async () => {
    const { reader, describe: asked } = readerOf((modifiedSince) =>
      modifiedSince === undefined ? { body: { name: 'Account' } } : { notModified: true },
    );
    const kept = keepingDescribes(reader);

    await kept.reader.describe('Account', '2026-10-22T14:00:00.000Z');
    expect(kept.bodies.has('Account')).toBe(false);

    expect(await kept.describeOf('Account')).toEqual({ name: 'Account' });
    expect(await kept.describeOf('Account')).toEqual({ name: 'Account' });
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('opens a lane as asked: one of a single row goes beside others', () => {
    const { reader } = readerOf(() => ({ body: {} }));

    keepingDescribes(reader).reader.lane({ oneRow: true });

    expect(reader.lane).toHaveBeenCalledWith({ oneRow: true });
  });
});
