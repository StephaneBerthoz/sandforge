import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { madeUpName, type MadeUpNameKind } from './madeUpNames.js';

/** A stream of bytes that a seed alone decides. */
function bytesOf(seed: string): () => number {
  let block = createHash('sha256').update(seed).digest();
  let at = 0;
  return () => {
    if (at === block.length) {
      block = createHash('sha256').update(block).digest();
      at = 0;
    }
    return block[at++];
  };
}

const KINDS: MadeUpNameKind[] = ['firstName', 'lastName', 'company'];

describe('madeUpName', () => {
  it.each(KINDS)('gives the same %s for the same bytes', (kind) => {
    expect(madeUpName(kind, bytesOf('one'))).toBe(madeUpName(kind, bytesOf('one')));
    expect(madeUpName(kind, bytesOf('one'))).not.toBe(madeUpName(kind, bytesOf('two')));
  });

  it.each(KINDS)('keeps 20,000 seeds of a %s apart, but for a chance or two', (kind) => {
    const names = Array.from({ length: 20_000 }, (_, i) => madeUpName(kind, bytesOf(`s${i}`)));
    expect(new Set(names).size).toBeGreaterThanOrEqual(19_998);
  });

  it('writes one word that starts with a capital, and what a company is after it', () => {
    for (let i = 0; i < 2000; i++) {
      expect(madeUpName('firstName', bytesOf(`w${i}`))).toMatch(/^[A-Z][a-z]{7,20}$/);
      expect(madeUpName('lastName', bytesOf(`w${i}`))).toMatch(/^[A-Z][a-z]{7,20}$/);
      expect(madeUpName('company', bytesOf(`w${i}`))).toMatch(/^[A-Z][a-z]{7,20} [A-Z][A-Za-z]+$/);
    }
  });

  it('draws again a name that holds a word nobody wants on a record', () => {
    const refused = Array.from({ length: 4000 }, (_, i) =>
      madeUpName('lastName', bytesOf(`u${i}`)).toLowerCase(),
    ).filter((name) => /salo|nazi|pute|jud|nig|sida/.test(name));
    expect(refused).toEqual([]);
  });
});
